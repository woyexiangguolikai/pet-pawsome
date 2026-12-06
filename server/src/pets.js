'use strict';

/**
 * DEV02 · 多宠物档案与健康资料授权（#2）
 *
 * 只做「档案 + 本单照护摘要 + 可见性/快照投影 + 运营按字段授权」。
 * 不实现支付、担保、轨迹追踪；不做消息调度（#7 只读消费计划数据）。
 *
 * 权限口径（产品决定 Q1/Q2/Q4/Q6/Q7）：
 *  - 档案 B–G 组（体重、免疫、过敏史、病史、用药）不对本单接单方整组开放；
 *  - 本单只读主人勾选的三段短文本，未填返回「未提供」，不得推断为「无过敏」；
 *  - 授权撤销立即失效，终态 +24h 到点失效（UTC 判定），不缓存；
 *  - 非参与者一律 403，不暴露授权是否存在；
 *  - 运营不开放整档浏览，仅按工单 + 字段 + 目的授权，且审计不记正文。
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody } = require('./http');
const { isManagedUploadUrl } = require('./safety');
const { authenticate, newUserId } = require('./auth');
const { readSealedAddress } = require('./requests');

const ACTIVE_LIMIT = 20;
const GRANT_TTL_MS = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const HIDDEN_LABEL = '宠物资料已隐藏';
const DEFAULT_AVATAR = '/assets/pet-default.png';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS pets (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  species      TEXT NOT NULL DEFAULT 'cat',
  breed        TEXT NOT NULL DEFAULT '',
  sex          TEXT NOT NULL DEFAULT 'unknown',
  birthday     TEXT,
  weight_kg    REAL,
  avatar_url   TEXT NOT NULL DEFAULT '',
  visibility   TEXT NOT NULL DEFAULT 'private',
  state        TEXT NOT NULL DEFAULT 'active',
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  archived_at  TEXT,
  deleted_at   TEXT
);

CREATE TABLE IF NOT EXISTS pet_health (
  pet_id          TEXT PRIMARY KEY REFERENCES pets(id) ON DELETE CASCADE,
  last_vaccine_at TEXT,
  next_vaccine_at TEXT,
  allergy_history TEXT NOT NULL DEFAULT '',
  medical_history TEXT NOT NULL DEFAULT '',
  meds_note       TEXT NOT NULL DEFAULT '',
  version         INTEGER NOT NULL DEFAULT 1,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pet_meds (
  id         TEXT PRIMARY KEY,
  pet_id     TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pet_post_refs (
  post_id     TEXT PRIMARY KEY,
  pet_id      TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  author_id   TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  snapshot    TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL,
  pet_id       TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  species      TEXT NOT NULL,
  service_type TEXT NOT NULL,
  dog_size     TEXT,
  leash_note   TEXT,
  address      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'open',
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS request_apps (
  id           TEXT PRIMARY KEY,
  request_id   TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  applicant_id TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id          TEXT PRIMARY KEY,
  request_id  TEXT,
  owner_id    TEXT NOT NULL,
  provider_id TEXT,
  pet_id      TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  service_type TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'confirmed',
  terminal_at TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS care_grants (
  order_id   TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL,
  pet_id     TEXT NOT NULL,
  allergies  TEXT NOT NULL DEFAULT '',
  limits     TEXT NOT NULL DEFAULT '',
  meds       TEXT NOT NULL DEFAULT '',
  flags      TEXT NOT NULL DEFAULT '{}',
  version    INTEGER NOT NULL DEFAULT 1,
  confirmed_at TEXT,
  revoked_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL,
  pet_id     TEXT,
  body       TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_tickets (
  id          TEXT PRIMARY KEY,
  pet_id      TEXT NOT NULL,
  assignee_id TEXT,
  field       TEXT NOT NULL,
  purpose     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open',
  expires_at  TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_audit (
  id        TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  actor_id  TEXT NOT NULL,
  pet_id    TEXT NOT NULL,
  field     TEXT NOT NULL,
  purpose   TEXT NOT NULL,
  reason    TEXT NOT NULL,
  result    TEXT NOT NULL,
  at        TEXT NOT NULL
);
`;

/* --------------------------- 纯函数（可单测） --------------------------- */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function charLength(s) {
  return Array.from(String(s)).length;
}

function shanghaiParts(ms) {
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function parseDateOnly(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12) return null;
  if (d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

/**
 * 年龄：按上海本地日期算满年/满月；不足 1 月返回「不足1个月」；
 * 月末生日以当月末日为月界（如 1-31 → 2-28/29）。
 */
function petAge(birthday, nowMs) {
  const b = parseDateOnly(birthday);
  if (!b) return null;
  const t = shanghaiParts(nowMs);
  let months = (t.y - b.y) * 12 + (t.m - b.m);
  const boundary = Math.min(b.d, daysInMonth(t.y, t.m));
  if (t.d < boundary) months -= 1;
  if (months < 0) return { months: -1, label: '未出生', future: true };

  const birthBoundary = Math.min(b.d, daysInMonth(t.y, t.m));
  if (months === 0 && t.d < birthBoundary) return { months: 0, label: '不足1个月' };

  const years = Math.floor(months / 12);
  const rest = months % 12;
  let label;
  if (months < 1) label = '不足1个月';
  else if (years === 0) label = `${rest}个月`;
  else if (rest === 0) label = `${years}岁`;
  else label = `${years}岁${rest}个月`;
  return { months, years, label };
}

function validateWeight(input) {
  if (input === null || input === undefined || input === '') return { ok: true, value: null };
  const raw = typeof input === 'number' ? String(input) : String(input).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { ok: false, message: '体重最多两位小数，不做四舍五入' };
  }
  const n = Number(raw);
  if (!(n >= 0.01 && n <= 500)) return { ok: false, message: '体重需在 0.01–500 kg 之间' };
  return { ok: true, value: n };
}

function validatePetName(input) {
  const v = typeof input === 'string' ? input.trim() : input;
  if (typeof v !== 'string' || !v) return { ok: false, message: '请填写宠物名字' };
  if (CONTROL_CHARS.test(v) || v.includes('\n')) return { ok: false, message: '名字包含不可见字符' };
  const n = charLength(v);
  if (n < 1) return { ok: false, message: '请填写宠物名字' };
  if (n > 20) return { ok: false, message: '名字最多 20 个字' };
  return { ok: true, value: v };
}

/** 埋点来源只收短枚举，防止把整段 URL 或参数带进来 */
function cleanSource(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return ['feed', 'mine', 'deep_link', 'message', 'order'].includes(s) ? s : 'unknown';
}

function envFlag(v) {
  return v === true || v === '1' || v === 'true';
}

/* ------------------------------ 路由注册 ------------------------------ */

function registerPets(router, deps) {
  const { db, tx, config, nowMs, nowIso, onHealthSaved } = deps;

  db.exec(SCHEMA);

  // DEV07：驱虫计划日期与疫苗同为提醒对象；老库用 ADD COLUMN 补齐
  {
    const cols = db.prepare('PRAGMA table_info(pet_health)').all().map((c) => c.name);
    if (!cols.includes('next_deworm_at')) db.exec('ALTER TABLE pet_health ADD COLUMN next_deworm_at TEXT');
  }

  const opsOpen = envFlag(config.opsSensitiveAccess);

  /* ---------------------------- 内部工具 ---------------------------- */

  function ownedPet(userId, petId, { withDeleted = false } = {}) {
    const row = db.prepare('SELECT * FROM pets WHERE id = ?').get(petId);
    if (!row) throw new HttpError(404, 'PET_NOT_FOUND', '宠物档案不存在');
    if (row.owner_id !== userId) throw new HttpError(404, 'PET_NOT_FOUND', '宠物档案不存在');
    if (!withDeleted && row.deleted_at) throw new HttpError(404, 'PET_NOT_FOUND', '宠物档案不存在');
    return row;
  }

  function countActive(ownerId) {
    return db.prepare(
      "SELECT COUNT(*) AS c FROM pets WHERE owner_id = ? AND state = 'active' AND deleted_at IS NULL"
    ).get(ownerId).c;
  }

  /** 关联判定：已发布需求 / 任意历史订单 / 仍带 pet_id 的已发布帖；草稿不计 */
  function petLinks(petId) {
    const req = db.prepare("SELECT COUNT(*) AS c FROM requests WHERE pet_id = ? AND status != 'draft'").get(petId).c;
    const ord = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE pet_id = ?').get(petId).c;
    const post = db.prepare('SELECT COUNT(*) AS c FROM pet_post_refs WHERE pet_id = ?').get(petId).c;
    return { requests: req, orders: ord, posts: post, linked: req + ord + post > 0 };
  }

  function healthRow(petId) {
    const row = db.prepare('SELECT * FROM pet_health WHERE pet_id = ?').get(petId);
    if (row) return row;
    const at = nowIso();
    db.prepare('INSERT INTO pet_health (pet_id, version, updated_at) VALUES (?, 1, ?)').run(petId, at);
    return db.prepare('SELECT * FROM pet_health WHERE pet_id = ?').get(petId);
  }

  function toPet(row) {
    const age = row.birthday ? petAge(row.birthday, nowMs()) : null;
    return {
      id: row.id,
      name: row.name,
      species: row.species,
      breed: row.breed,
      sex: row.sex,
      birthday: row.birthday || null,
      age: age ? { label: age.label, months: age.months } : null,
      weightKg: row.weight_kg,
      avatarUrl: row.avatar_url,
      visibility: row.visibility,
      state: row.state,
      version: row.version,
      archivedAt: row.archived_at,
      updatedAt: row.updated_at
    };
  }

  function toHealth(row) {
    return {
      lastVaccineAt: row.last_vaccine_at,
      nextVaccineAt: row.next_vaccine_at,
      nextDewormAt: row.next_deworm_at,
      allergyHistory: row.allergy_history,
      medicalHistory: row.medical_history,
      medsNote: row.meds_note,
      version: row.version
    };
  }

  /** 公开卡：固定四项 + 1 张头像，无相册、无逐字段开关 */
  function publicCard(pet) {
    if (!pet || pet.deleted_at || pet.state === 'archived' || pet.visibility !== 'community') {
      return { hidden: true, label: HIDDEN_LABEL };
    }
    return {
      hidden: false,
      name: pet.name,
      species: pet.species,
      breed: pet.breed,
      sex: pet.sex,
      avatarUrl: pet.avatar_url || DEFAULT_AVATAR
    };
  }

  /**
   * 旧帖快照：正文与档案名保留，但卡片隐藏（私密 / 归档 / 删除）时不得再回头像。
   * 冻结快照本身不改写，只在读取时按当前可见性投影。
   */
  function snapshotView(raw, card) {
    let snap = {};
    try { snap = JSON.parse(raw || '{}'); } catch { snap = {}; }
    const hidden = Boolean(card && card.hidden);
    return {
      ...snap,
      avatarUrl: hidden ? '' : (snap.avatarUrl || ''),
      avatarHidden: hidden
    };
  }

  function grantState(order) {
    const grant = db.prepare('SELECT * FROM care_grants WHERE order_id = ?').get(order.id);
    const terminal = order.terminal_at;
    const expired = Boolean(terminal) && nowMs() >= Date.parse(terminal) + GRANT_TTL_MS;
    return { grant, expired };
  }

  const CARE_FIELDS = [
    { key: 'allergies', flag: 'allergies', label: '过敏原及避忌' },
    { key: 'limits', flag: 'limits', label: '本次照护限制' },
    { key: 'meds', flag: 'meds', label: '当前用药注意' }
  ];

  function careSummaryView(grant) {
    let flags = {};
    try { flags = JSON.parse(grant.flags || '{}'); } catch { flags = {}; }
    const out = {};
    for (const f of CARE_FIELDS) {
      const on = Boolean(flags[f.flag]);
      out[f.key] = on
        ? { provided: true, label: f.label, text: grant[f.key] || '' }
        : { provided: false, label: f.label, text: '未提供' };
    }
    return { orderId: grant.order_id, petId: grant.pet_id, fields: out, version: grant.version, confirmedAt: grant.confirmed_at };
  }

  function assertParticipant(order, userId) {
    const isOwner = order.owner_id === userId;
    const isProvider = order.provider_id === userId;
    if (!isOwner && !isProvider) {
      // 非参与者：不区分「不存在」与「无权限」，不暴露授权是否存在
      throw new HttpError(403, 'FORBIDDEN', '无法访问该内容');
    }
    return { isOwner, isProvider };
  }

  /* ------------------------------ 档案 CRUD ------------------------------ */

  router.add('GET', '/api/pets', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const state = ctx.query.get('state') === 'archived' ? 'archived' : 'active';
    const rows = db.prepare(
      'SELECT * FROM pets WHERE owner_id = ? AND state = ? AND deleted_at IS NULL ORDER BY created_at'
    ).all(user.id, state);
    sendJson(ctx.res, 200, {
      items: rows.map(toPet),
      activeCount: countActive(user.id),
      limit: ACTIVE_LIMIT
    });
  });

  router.add('POST', '/api/pets', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const fields = {};

    const name = validatePetName(body.name);
    if (!name.ok) fields.name = name.message;

    const species = ['cat', 'dog', 'other'].includes(body.species) ? body.species : 'cat';
    const sex = ['male', 'female', 'unknown'].includes(body.sex) ? body.sex : 'unknown';
    const visibility = body.visibility === 'community' ? 'community' : 'private';

    let birthday = null;
    if (body.birthday) {
      const parsed = parseDateOnly(body.birthday);
      if (!parsed) fields.birthday = '请填写正确的生日';
      else {
        const today = shanghaiParts(nowMs());
        const todayStr = `${today.y}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`;
        if (body.birthday > todayStr) fields.birthday = '生日不能晚于今天';
        else birthday = body.birthday;
      }
    }

    const weight = validateWeight(body.weightKg);
    if (!weight.ok) fields.weightKg = weight.message;

    const breed = typeof body.breed === 'string' ? body.breed.trim() : '';
    if (charLength(breed) > 30) fields.breed = '品种最多 30 个字';

    if (Object.keys(fields).length) {
      throw new HttpError(400, 'VALIDATION_FAILED', '档案填写有误，请检查标红项', fields);
    }

    if (countActive(user.id) >= ACTIVE_LIMIT) {
      throw new HttpError(409, 'PET_LIMIT_REACHED', `在养宠物已达 ${ACTIVE_LIMIT} 只上限，请联系运营`);
    }

    const at = nowIso();
    const id = `p_${crypto.randomBytes(6).toString('hex')}`;
    tx(db, () => {
      db.prepare(
        `INSERT INTO pets (id, owner_id, name, species, breed, sex, birthday, weight_kg, visibility, state, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)`
      ).run(id, user.id, name.value, species, breed, sex, birthday, weight.value, visibility, at, at);
      db.prepare('INSERT INTO pet_health (pet_id, version, updated_at) VALUES (?, 1, ?)').run(id, at);
    });

    const row = db.prepare('SELECT * FROM pets WHERE id = ?').get(id);
    // DEV10：字段完成度按档案必填项计，不含姓名本身
    const filled = [breed, birthday, weight.value].filter((x) => x !== null && x !== '' && x !== undefined).length;
    ctx.track('pet_create_success', {
      species,
      field_completeness: Number((filled / 3).toFixed(2))
    }, { userId: user.id, objectType: 'pet', objectId: id });
    sendJson(ctx.res, 201, { pet: toPet(row), activeCount: countActive(user.id), limit: ACTIVE_LIMIT });
  });

  router.add('GET', '/api/pets/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    sendJson(ctx.res, 200, { pet: toPet(pet), links: petLinks(pet.id) });
  });

  router.add('PATCH', '/api/pets/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    const body = await readBody(ctx.req);
    const fields = {};

    if (pet.state === 'archived') throw new HttpError(409, 'PET_ARCHIVED', '已归档档案不可编辑');

    const version = Number(body.version);
    if (!Number.isInteger(version)) fields.version = '缺少版本号';
    else if (version !== pet.version) {
      throw new HttpError(409, 'VERSION_CONFLICT', '档案已在其他设备更新，请刷新后重新提交', {
        currentVersion: pet.version,
        current: toPet(pet)
      });
    }

    const patch = {};
    if ('name' in body) {
      const r = validatePetName(body.name);
      if (!r.ok) fields.name = r.message; else patch.name = r.value;
    }
    if ('breed' in body) {
      const v = typeof body.breed === 'string' ? body.breed.trim() : '';
      if (charLength(v) > 30) fields.breed = '品种最多 30 个字'; else patch.breed = v;
    }
    if ('sex' in body) {
      if (!['male', 'female', 'unknown'].includes(body.sex)) fields.sex = '请选择性别';
      else patch.sex = body.sex;
    }
    if ('birthday' in body) {
      if (!body.birthday) patch.birthday = null;
      else {
        const parsed = parseDateOnly(body.birthday);
        if (!parsed) fields.birthday = '请填写正确的生日';
        else {
          const today = shanghaiParts(nowMs());
          const todayStr = `${today.y}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`;
          if (body.birthday > todayStr) fields.birthday = '生日不能晚于今天';
          else patch.birthday = body.birthday;
        }
      }
    }
    if ('weightKg' in body) {
      const r = validateWeight(body.weightKg);
      if (!r.ok) fields.weightKg = r.message; else patch.weightKg = r.value;
    }
    if ('avatarUrl' in body) {
      // 只接受本机上传目录里的图片地址：外部 URL 与临时路径等于绕过图片机审
      const url = typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() : '';
      if (url && !isManagedUploadUrl(url)) fields.avatarUrl = '头像需先上传再引用';
      else patch.avatar_url = url;
    }
    if ('visibility' in body) {
      if (!['private', 'community'].includes(body.visibility)) fields.visibility = '可见范围不正确';
      else patch.visibility = body.visibility;
    }

    if (Object.keys(fields).length) {
      throw new HttpError(400, 'VALIDATION_FAILED', '档案填写有误，请检查标红项', fields);
    }

    const columns = {
      name: 'name', breed: 'breed', sex: 'sex', birthday: 'birthday',
      weightKg: 'weight_kg', avatar_url: 'avatar_url', visibility: 'visibility'
    };
    const sets = [];
    const values = [];
    for (const [k, col] of Object.entries(columns)) {
      if (k in patch) { sets.push(`${col} = ?`); values.push(patch[k]); }
    }
    sets.push('version = version + 1');
    sets.push('updated_at = ?');
    values.push(nowIso(), pet.id);

    db.prepare(`UPDATE pets SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    const row = db.prepare('SELECT * FROM pets WHERE id = ?').get(pet.id);
    sendJson(ctx.res, 200, { pet: toPet(row) });
  });

  router.add('POST', '/api/pets/:id/archive', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    if (pet.state === 'archived') {
      sendJson(ctx.res, 200, { pet: toPet(pet), alreadyArchived: true });
      return;
    }
    const at = nowIso();
    db.prepare("UPDATE pets SET state = 'archived', archived_at = ?, updated_at = ?, version = version + 1 WHERE id = ?")
      .run(at, at, pet.id);
    const row = db.prepare('SELECT * FROM pets WHERE id = ?').get(pet.id);
    sendJson(ctx.res, 200, { pet: toPet(row), links: petLinks(pet.id) });
  });

  router.add('DELETE', '/api/pets/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    const links = petLinks(pet.id);
    if (links.linked) {
      throw new HttpError(409, 'PET_LINKED', '该宠物已有历史记录，只能归档，不能删除', { links });
    }
    const at = nowIso();
    tx(db, () => {
      db.prepare('UPDATE pets SET deleted_at = ?, updated_at = ? WHERE id = ?').run(at, at, pet.id);
      db.prepare('UPDATE drafts SET pet_id = NULL WHERE pet_id = ?').run(pet.id);
    });
    sendJson(ctx.res, 200, { ok: true, deletedId: pet.id, draftsCleared: true });
  });

  /* ------------------------------ 健康资料 ------------------------------ */

  router.add('GET', '/api/pets/:id/health', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    const health = healthRow(pet.id);
    const meds = db.prepare('SELECT * FROM pet_meds WHERE pet_id = ? ORDER BY created_at').all(pet.id);
    sendJson(ctx.res, 200, { health: toHealth(health), meds });
  });

  router.add('PATCH', '/api/pets/:id/health', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    const body = await readBody(ctx.req);
    const health = healthRow(pet.id);
    const fields = {};

    const version = Number(body.version);
    if (Number.isInteger(version) && version !== health.version) {
      throw new HttpError(409, 'VERSION_CONFLICT', '健康资料已在其他设备更新，请刷新后重新提交', {
        currentVersion: health.version,
        current: toHealth(health)
      });
    }

    const dateField = (name, value, label) => {
      if (value === null || value === '') return null;
      if (!parseDateOnly(value)) { fields[name] = `${label}格式不正确`; return null; }
      return value;
    };

    const next = {
      last_vaccine_at: 'lastVaccineAt' in body ? dateField('lastVaccineAt', body.lastVaccineAt, '上次免疫日期') : health.last_vaccine_at,
      next_vaccine_at: 'nextVaccineAt' in body ? dateField('nextVaccineAt', body.nextVaccineAt, '下次计划日期') : health.next_vaccine_at,
      next_deworm_at: 'nextDewormAt' in body ? dateField('nextDewormAt', body.nextDewormAt, '驱虫计划日期') : health.next_deworm_at
    };

    if (next.next_vaccine_at) {
      const today = shanghaiParts(nowMs());
      const todayStr = `${today.y}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`;
      if (next.next_vaccine_at < todayStr) fields.nextVaccineAt = '下次计划日期不能早于今天';
    }
    if (next.next_vaccine_at && next.last_vaccine_at && next.next_vaccine_at < next.last_vaccine_at) {
      fields.nextVaccineAt = '下次计划不能早于上次记录';
    }
    if (next.next_deworm_at) {
      const today = shanghaiParts(nowMs());
      const todayStr = `${today.y}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`;
      if (next.next_deworm_at < todayStr) fields.nextDewormAt = '驱虫计划日期不能早于今天';
    }

    for (const [key, label] of [['allergyHistory', '过敏史'], ['medicalHistory', '病史'], ['medsNote', '用药注意']]) {
      if (key in body) {
        const v = typeof body[key] === 'string' ? body[key].trim() : '';
        if (charLength(v) > 200) fields[key] = `${label}最多 200 个字`;
      }
    }

    if (Object.keys(fields).length) {
      throw new HttpError(400, 'VALIDATION_FAILED', '健康资料填写有误，请检查标红项', fields);
    }

    const sets = ['version = version + 1', 'updated_at = ?'];
    const values = [nowIso()];
    if ('lastVaccineAt' in body) { sets.push('last_vaccine_at = ?'); values.push(next.last_vaccine_at); }
    if ('nextVaccineAt' in body) { sets.push('next_vaccine_at = ?'); values.push(next.next_vaccine_at); }
    if ('nextDewormAt' in body) { sets.push('next_deworm_at = ?'); values.push(next.next_deworm_at); }
    for (const key of ['allergyHistory', 'medicalHistory', 'medsNote']) {
      if (key in body) {
        const col = key === 'allergyHistory' ? 'allergy_history' : key === 'medicalHistory' ? 'medical_history' : 'meds_note';
        sets.push(`${col} = ?`);
        values.push(String(body[key]).trim());
      }
    }
    values.push(pet.id);
    db.prepare(`UPDATE pet_health SET ${sets.join(', ')} WHERE pet_id = ?`).run(...values);

    // DEV07：日期保存成功后按新排期重建提醒；旧日期的未发送任务在这里作废
    if (typeof onHealthSaved === 'function') onHealthSaved(pet);

    sendJson(ctx.res, 200, { health: toHealth(healthRow(pet.id)) });
  });

  router.add('POST', '/api/pets/:id/meds', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    const body = await readBody(ctx.req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new HttpError(400, 'VALIDATION_FAILED', '请填写用药名称', { name: '请填写用药名称' });
    if (charLength(name) > 40) throw new HttpError(400, 'VALIDATION_FAILED', '用药名称最多 40 个字', { name: '用药名称最多 40 个字' });
    const id = `med_${crypto.randomBytes(5).toString('hex')}`;
    db.prepare('INSERT INTO pet_meds (id, pet_id, name, note, started_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, pet.id, name, typeof body.note === 'string' ? body.note.trim() : '', body.startedAt || null, nowIso());
    sendJson(ctx.res, 201, {
      med: db.prepare('SELECT * FROM pet_meds WHERE id = ?').get(id),
      petId: pet.id
    });
  });

  /* ---------------------------- 可见性与公开卡 ---------------------------- */

  router.add('POST', '/api/pets/:id/visibility', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const pet = ownedPet(user.id, ctx.params.id);
    const body = await readBody(ctx.req);
    if (!['private', 'community'].includes(body.visibility)) {
      throw new HttpError(400, 'VALIDATION_FAILED', '可见范围不正确', { visibility: '请选择可见范围' });
    }
    db.prepare('UPDATE pets SET visibility = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run(body.visibility, nowIso(), pet.id);
    const row = db.prepare('SELECT * FROM pets WHERE id = ?').get(pet.id);
    ctx.track('pet_visibility_change', {
      from_visibility: pet.visibility,
      to_visibility: body.visibility
    }, { userId: user.id, objectType: 'pet', objectId: pet.id });
    // 关闭社区展示时，提示仍生效的本单授权，并提供立即撤回
    const grants = db.prepare(
      `SELECT g.order_id AS orderId, g.pet_id AS petId, o.provider_id AS providerId, o.status
         FROM care_grants g JOIN orders o ON o.id = g.order_id
        WHERE g.pet_id = ? AND g.revoked_at IS NULL
          AND (o.terminal_at IS NULL OR ? < ?)`
    ).all(pet.id, Date.parse(nowIso()), '9999');
    sendJson(ctx.res, 200, {
      pet: toPet(row),
      activeGrants: body.visibility === 'private' ? grants : [],
      canRevokeNow: body.visibility === 'private' && grants.length > 0
    });
  });

  router.add('GET', '/api/community/posts/:postId/pet-card', async (ctx) => {
    const ref = db.prepare('SELECT * FROM pet_post_refs WHERE post_id = ?').get(ctx.params.postId);
    if (!ref) throw new HttpError(404, 'POST_NOT_FOUND', '内容不存在');
    const pet = db.prepare('SELECT * FROM pets WHERE id = ?').get(ref.pet_id);
    const card = publicCard(pet);
    sendJson(ctx.res, 200, {
      postId: ref.post_id,
      body: ref.body,
      card,
      snapshot: snapshotView(ref.snapshot, card)
    });
  });

  router.add('GET', '/api/requests/:id', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const reqRow = db.prepare('SELECT * FROM requests WHERE id = ?').get(ctx.params.id);
    if (!reqRow) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    const pet = db.prepare('SELECT * FROM pets WHERE id = ?').get(reqRow.pet_id);
    const app = db.prepare('SELECT * FROM request_apps WHERE request_id = ? AND applicant_id = ?').get(reqRow.id, user.id);
    const isOwner = reqRow.owner_id === user.id;
    if (!isOwner && !app) throw new HttpError(403, 'FORBIDDEN', '无法访问该内容');

    // 未选中者不见档案年龄、精确体重、健康字段与详细地址
    const payload = {
      id: reqRow.id,
      species: reqRow.species,
      serviceType: reqRow.service_type,
      dogSize: reqRow.dog_size,
      leashNote: reqRow.leash_note,
      status: reqRow.status,
      petName: pet ? pet.name : '',
      applicantStatus: app ? app.status : null
    };
    if (isOwner) {
      // #4 起详细地址加密存储：本路由只做角色判定，解密交给 requests.js 的保险箱
      payload.address = reqRow.address_sealed
        ? readSealedAddress(config, reqRow.address_sealed)
        : reqRow.address;
      payload.pet = pet ? { id: pet.id, birthday: pet.birthday, weightKg: pet.weight_kg } : null;
    }
    ctx.track('request_detail_view', {
      service_type: reqRow.service_type,
      source: cleanSource(ctx.query.get('from')),
      request_state: reqRow.status
    }, { userId: user.id, objectType: 'request', objectId: reqRow.id });
    sendJson(ctx.res, 200, { request: payload, viewer: isOwner ? 'owner' : 'applicant' });
  });

  /* --------------------------- 本单照护摘要授权 --------------------------- */

  function careBody(body, fields) {
    for (const [key, label] of [['allergies', '过敏原及避忌'], ['limits', '本次照护限制'], ['meds', '当前用药注意']]) {
      if (key in body) {
        const v = typeof body[key] === 'string' ? body[key].trim() : '';
        if (charLength(v) > 200) fields[key] = `${label}最多 200 个字`;
      }
    }
  }

  router.add('POST', '/api/orders/:id/care-summary', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(ctx.params.id);
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (order.owner_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '无法访问该内容');

    const body = await readBody(ctx.req);
    const fields = {};
    careBody(body, fields);
    if (body.confirmed !== true) fields.confirmed = '修改照护摘要需主人再次确认';
    if (Object.keys(fields).length) {
      throw new HttpError(400, 'VALIDATION_FAILED', '照护摘要填写有误', fields);
    }

    const flags = {
      allergies: Boolean(body.flags && body.flags.allergies),
      limits: Boolean(body.flags && body.flags.limits),
      meds: Boolean(body.flags && body.flags.meds)
    };
    const at = nowIso();
    const existing = db.prepare('SELECT * FROM care_grants WHERE order_id = ?').get(order.id);
    if (existing) {
      db.prepare(
        `UPDATE care_grants SET allergies = ?, limits = ?, meds = ?, flags = ?, version = version + 1,
                confirmed_at = ?, revoked_at = NULL, updated_at = ? WHERE order_id = ?`
      ).run(body.allergies || '', body.limits || '', body.meds || '', JSON.stringify(flags), at, at, order.id);
    } else {
      db.prepare(
        `INSERT INTO care_grants (order_id, owner_id, pet_id, allergies, limits, meds, flags, version, confirmed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(order.id, user.id, order.pet_id, body.allergies || '', body.limits || '', body.meds || '', JSON.stringify(flags), at, at);
    }
    const grant = db.prepare('SELECT * FROM care_grants WHERE order_id = ?').get(order.id);
    sendJson(ctx.res, 200, { summary: careSummaryView(grant) });
  });

  router.add('GET', '/api/orders/:id/care-summary', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(ctx.params.id);
    if (!order) throw new HttpError(403, 'FORBIDDEN', '无法访问该内容');
    const { isOwner } = assertParticipant(order, user.id);
    const { grant, expired } = grantState(order);

    if (isOwner) {
      if (!grant) sendJson(ctx.res, 200, { summary: null, state: 'EMPTY' });
      else sendJson(ctx.res, 200, { summary: careSummaryView(grant), state: 'OWNER' });
      return;
    }

    // 接单方：未授权 / 撤回 / 过期三类 403 分离
    if (expired && grant) throw new HttpError(403, 'GRANT_EXPIRED', '授权已到期，后续不可查看');
    if (expired && !grant) throw new HttpError(403, 'GRANT_REQUIRED', '需要主人授权后才能查看');
    if (!grant) throw new HttpError(403, 'GRANT_REQUIRED', '需要主人授权后才能查看');
    if (grant.revoked_at) throw new HttpError(403, 'GRANT_REVOKED', '授权已撤回，后续不可查看，已读信息无法收回');
    sendJson(ctx.res, 200, { summary: careSummaryView(grant), state: 'GRANTED' });
  });

  router.add('POST', '/api/orders/:id/care-summary/revoke', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(ctx.params.id);
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (order.owner_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '无法访问该内容');
    const grant = db.prepare('SELECT * FROM care_grants WHERE order_id = ?').get(order.id);
    if (!grant) throw new HttpError(409, 'GRANT_REQUIRED', '尚未授权，无需撤回');
    db.prepare('UPDATE care_grants SET revoked_at = ?, updated_at = ? WHERE order_id = ?').run(nowIso(), nowIso(), order.id);
    sendJson(ctx.res, 200, {
      ok: true,
      notice: '后续不可查看，已读信息无法收回',
      revokedAt: db.prepare('SELECT revoked_at FROM care_grants WHERE order_id = ?').get(order.id).revoked_at
    });
  });

  router.add('GET', '/api/orders/:id/summary', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(ctx.params.id);
    if (!order) throw new HttpError(403, 'FORBIDDEN', '无法访问该内容');
    assertParticipant(order, user.id);
    const pet = db.prepare('SELECT name, species FROM pets WHERE id = ?').get(order.pet_id);
    // 历史订单只向参与方显示必要业务摘要，不固化可过期的健康卡
    sendJson(ctx.res, 200, {
      order: {
        id: order.id,
        status: order.status,
        serviceType: order.service_type,
        petName: pet ? pet.name : '',
        petSpecies: pet ? pet.species : '',
        terminalAt: order.terminal_at
      }
    });
  });

  /* ---------------------------- 运营按字段授权 ---------------------------- */

  router.add('GET', '/api/ops/pets/:id', async (ctx) => {
    authenticate(db, ctx.req);
    throw new HttpError(403, 'OPS_BULK_FORBIDDEN', '不支持整档浏览，请按工单字段授权查看');
  });

  router.add('GET', '/api/ops/pets/:id/field', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    if (!opsOpen) throw new HttpError(403, 'OPS_NOT_OPEN', '数据分类未签核，敏感字段访问未开放');

    const petId = ctx.params.id;
    const field = ctx.query.get('field') || '';
    const ticketId = ctx.query.get('ticketId') || '';
    const reason = ctx.query.get('reason') || '';
    if (!ticketId) throw new HttpError(400, 'TICKET_REQUIRED', '缺少工单号');

    const ticket = db.prepare('SELECT * FROM ops_tickets WHERE id = ?').get(ticketId);
    if (!ticket || ticket.pet_id !== petId) throw new HttpError(403, 'TICKET_INVALID', '工单与目标不匹配');
    if (ticket.status !== 'open') throw new HttpError(403, 'TICKET_CLOSED', '工单已结束');
    if (ticket.assignee_id && ticket.assignee_id !== user.id) throw new HttpError(403, 'TICKET_NOT_ASSIGNED', '未分派给你');
    if (ticket.field !== field) throw new HttpError(403, 'FIELD_NOT_GRANTED', '该字段未在工单授权范围内');
    if (ticket.expires_at && nowMs() > Date.parse(ticket.expires_at)) throw new HttpError(403, 'TICKET_EXPIRED', '工单授权已过期');

    const health = healthRow(petId);
    const allowed = { allergy_history: health.allergy_history, next_vaccine_at: health.next_vaccine_at };
    if (!(field in allowed)) throw new HttpError(400, 'FIELD_UNKNOWN', '不支持的字段');

    // 审计：记工单号、操作者、对象、字段、理由、时间、结果，不记正文
    db.prepare(
      'INSERT INTO ops_audit (id, ticket_id, actor_id, pet_id, field, purpose, reason, result, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(`au_${crypto.randomBytes(5).toString('hex')}`, ticketId, user.id, petId, field, ticket.purpose, reason, 'allowed', nowIso());

    sendJson(ctx.res, 200, {
      petId,
      field,
      value: allowed[field],
      purpose: ticket.purpose,
      auditLogged: true
    });
  });

  return { ACTIVE_LIMIT, petAge, validateWeight, validatePetName };
}

module.exports = { registerPets, petAge, validateWeight, validatePetName, ACTIVE_LIMIT, GRANT_TTL_MS };
