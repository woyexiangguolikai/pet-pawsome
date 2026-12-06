'use strict';

/**
 * DEV04 · 需求发布、申请与原子选人（#4）
 *
 * 只做信息撮合：不实现支付、担保、轨迹追踪，也不做会话与评价（#5/#6）。
 *
 * 关键口径（PRD 5.3 / 6.2 / 8 / 9）：
 *  - 一个需求只能有一名接单方；选人是单个事务，第二个请求一律 409，不覆盖已选人；
 *  - 选中即「已确认」，没有「待确认」中间态，接单方无需二次确认；
 *  - 详细地址加密存储，仅发布方与被选中的接单方可通过独立接口读取；
 *    申请人、游客、未中选者只看到区县 + 模糊地点，公开接口不返回地址字段；
 *  - 同一用户对同一需求只有一条有效申请（撤回后可再申请一次）；
 *  - 选人成功后给被选中者写入站内通知，未中选者各一条，每单一次。
 *
 * 与 DEV02 的边界：`requests` / `request_apps` 两张表由 #2 建表（最小字段），
 * 本单以追加列的方式补齐 PRD 字段，不改既有列语义，故 #2 的用例保持有效。
 * 详细地址写入 `requests.address_sealed`（AES-256-GCM），`address` 保留给
 * 历史数据与 #2 的读取路径，本单不再写入明文。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError, sendJson, readBody } = require('./http');
const { authenticate } = require('./auth');
const { createAddressAccess } = require('./address-access');

const SERVICE_TYPES = { dog_walking: '遛狗', cat_feeding: '上门喂食' };

/** 埋点只记价格区间，不记具体金额（PRD 12.1 最小化） */
function priceBand(cents) {
  const yuan = Math.round(Number(cents || 0) / 100);
  if (yuan < 30) return 'lt_30';
  if (yuan < 50) return '30_49';
  if (yuan < 80) return '50_79';
  if (yuan < 120) return '80_119';
  return 'gte_120';
}

const DOG_SIZES = ['小型', '中型', '大型'];
const DISTRICTS = ['青秀区', '兴宁区', '江南区', '西乡塘区', '良庆区', '邕宁区', '武鸣区'];
const FOREIGN_CITIES = [
  '桂林', '柳州', '北海', '防城港', '钦州', '贵港', '玉林', '百色',
  '贺州', '河池', '来宾', '崇左', '梧州', '广州', '深圳', '北京', '上海', '成都'
];

const OPEN = 'open';
const CONFIRMED = 'confirmed';
const CANCELLED = 'cancelled';
const EXPIRED = 'expired';

const LEAD_MS = 2 * 60 * 60 * 1000;
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const SEAL_PREFIX = 'v1.';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id           TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL,
  type         TEXT NOT NULL,
  related_type TEXT,
  related_id   TEXT,
  payload      TEXT NOT NULL DEFAULT '{}',
  read_at      TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notify_recipient ON notifications(recipient_id, created_at);

CREATE TABLE IF NOT EXISTS request_events (
  id         TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  type       TEXT NOT NULL,
  actor_id   TEXT,
  idem_key   TEXT,
  payload    TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_req_event_idem
  ON request_events(request_id, idem_key) WHERE idem_key IS NOT NULL;
`;

/* ------------------------------ 纯函数 ------------------------------ */

function charLength(s) {
  return Array.from(String(s)).length;
}

/** 上海本地「日期 + 时刻」转时间戳；非法返回 null */
function shanghaiMs(date, time) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (typeof time !== 'string' || !/^\d{2}:\d{2}$/.test(time)) return null;
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  const ms = Date.UTC(y, m - 1, d, hh - 8, mm);
  const back = new Date(ms + 8 * 60 * 60 * 1000);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() + 1 !== m || back.getUTCDate() !== d) return null;
  return ms;
}

/** 价格：字符串校验避免浮点四舍五入；返回分 */
function parsePrice(raw) {
  const text = typeof raw === 'number' ? String(raw) : String(raw === undefined || raw === null ? '' : raw).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { error: '单次价格最多两位小数' };
  const cents = Math.round(Number(text) * 100);
  if (cents > 500000) return { error: '单次价格不超过 5000 元' };
  return { cents };
}

/** 地址文本兜底：必须落在南宁，且不得出现其他城市名 */
function addressProblem(address) {
  if (!address) return '请填写详细地址';
  if (charLength(address) < 6) return '请填写可识别的门牌或小区';
  if (charLength(address) > 120) return '详细地址最多 120 个字';
  const foreign = FOREIGN_CITIES.find((c) => address.includes(c));
  if (foreign) return '仅支持南宁市范围内的服务';
  const inNanning = address.includes('南宁') || DISTRICTS.some((d) => address.includes(d));
  if (!inNanning) return '仅支持南宁市范围内的服务';
  return '';
}

function validatePublish(body) {
  const fields = {};
  const text = (k) => (typeof body[k] === 'string' ? body[k].trim() : '');

  if (!SERVICE_TYPES[body.serviceType]) fields.serviceType = '请选择服务类型';
  if (!text('petId')) fields.petId = '请选择宠物';

  const date = text('serviceDate');
  const startTime = text('startTime');
  const endTime = text('endTime');
  const startMs = shanghaiMs(date, startTime);
  const endMs = shanghaiMs(date, endTime);
  if (!startMs) fields.serviceDate = '请选择服务日期与开始时间';
  if (!endMs) fields.endTime = '请选择结束时间';
  if (startMs && endMs && endMs <= startMs) fields.endTime = '结束时间需晚于开始时间';

  if (!DISTRICTS.includes(text('district'))) fields.district = '请选择南宁市行政区';
  const areaText = text('areaText');
  if (charLength(areaText) < 2) fields.areaText = '请填写模糊地点，如小区或地标';
  if (charLength(areaText) > 40) fields.areaText = '模糊地点最多 40 个字';

  const address = text('address');
  const addrErr = addressProblem(address);
  if (addrErr) fields.address = addrErr;

  const price = parsePrice(body.price);
  if (price.error) fields.price = price.error;
  else if (price.cents === 0 && body.freeConfirmed !== true) fields.price = '0 元需确认是无偿服务';

  const notes = text('notes');
  if (charLength(notes) > 500) fields.notes = '备注最多 500 个字';

  if (body.serviceType === 'dog_walking') {
    if (!DOG_SIZES.includes(text('dogSize'))) fields.dogSize = '请选择犬只体型';
    const leash = text('leashNote');
    if (!leash) fields.leashNote = '请填写牵引注意事项';
    if (charLength(leash) > 200) fields.leashNote = '牵引注意事项最多 200 个字';
  }
  if (body.serviceType === 'cat_feeding') {
    const times = Number(body.feedTimes);
    if (!Number.isInteger(times) || times < 1 || times > 6) fields.feedTimes = '喂食次数为 1–6 次';
    const portion = text('portion');
    if (!portion) fields.portion = '请填写每餐份量';
    if (charLength(portion) > 100) fields.portion = '份量说明最多 100 个字';
    const handover = text('handover');
    if (!handover) fields.handover = '请填写入户交接说明';
    if (charLength(handover) > 200) fields.handover = '入户交接说明最多 200 个字';
  }

  if (Object.keys(fields).length) return { fields };

  return {
    fields: null,
    value: {
      serviceType: body.serviceType,
      petId: text('petId'),
      serviceDate: date,
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(endMs).toISOString(),
      startMs,
      endMs,
      district: text('district'),
      areaText,
      address,
      priceCents: price.cents,
      notes,
      dogSize: body.serviceType === 'dog_walking' ? text('dogSize') : null,
      leashNote: body.serviceType === 'dog_walking' ? text('leashNote') : null,
      feedTimes: body.serviceType === 'cat_feeding' ? Number(body.feedTimes) : null,
      portion: body.serviceType === 'cat_feeding' ? text('portion') : null,
      handover: body.serviceType === 'cat_feeding' ? text('handover') : null
    }
  };
}

/* ------------------------------ 地址保险箱 ------------------------------ */

const vaults = new Map();

function vaultFor(dataDir) {
  if (vaults.has(dataDir)) return vaults.get(dataDir);
  let key = null;
  const envKey = process.env.ADDRESS_KEY;
  if (envKey) {
    key = crypto.createHash('sha256').update(envKey).digest();
  } else {
    const file = path.join(dataDir, '.address-key');
    try {
      const hex = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(hex)) key = Buffer.from(hex, 'hex');
    } catch { /* 首次运行 */ }
    if (!key) {
      key = crypto.randomBytes(32);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, key.toString('hex'), { mode: 0o600 });
    }
  }

  const vault = {
    seal(plain) {
      if (!plain) return '';
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return `${SEAL_PREFIX}${iv.toString('hex')}.${cipher.getAuthTag().toString('hex')}.${data.toString('hex')}`;
    },
    open(sealed) {
      if (!sealed) return '';
      if (!sealed.startsWith(SEAL_PREFIX)) return sealed; // 历史明文（#2 种子数据）原样返回
      const [ivHex, tagHex, dataHex] = sealed.slice(SEAL_PREFIX.length).split('.');
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
        decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
        return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
      } catch {
        return '';
      }
    }
  };
  vaults.set(dataDir, vault);
  return vault;
}

/** 供其它模块读取地址（仅发布方/被选中者路径调用） */
function readSealedAddress(config, sealed) {
  if (!sealed) return '';
  return vaultFor(config.dataDir).open(sealed);
}

/* ------------------------------ 模块 ------------------------------ */

function registerRequests(router, { db, tx, config, nowMs, nowIso, notifications, safety }) {
  db.exec(SCHEMA);

  const vault = vaultFor(config.dataDir);
  // 地址可见性统一由 address-access 裁决（含主动分享、精度、撤回、拉黑、终态）
  const addressAccess = createAddressAccess({ db, openSealed: (sealed) => vault.open(sealed) });

  function ensureColumn(table, column, ddl) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }

  ensureColumn('requests', 'city', "city TEXT NOT NULL DEFAULT '南宁'");
  ensureColumn('requests', 'district', "district TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'area_text', "area_text TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'address_sealed', "address_sealed TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'price_cents', 'price_cents INTEGER');
  ensureColumn('requests', 'notes', "notes TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'feed_times', 'feed_times INTEGER');
  ensureColumn('requests', 'portion', "portion TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'handover', "handover TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'service_date', "service_date TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'start_at', "start_at TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'end_at', "end_at TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'selected_provider_id', 'selected_provider_id TEXT');
  ensureColumn('requests', 'version', 'version INTEGER NOT NULL DEFAULT 1');
  ensureColumn('requests', 'updated_at', "updated_at TEXT NOT NULL DEFAULT ''");
  ensureColumn('requests', 'cancelled_at', 'cancelled_at TEXT');
  ensureColumn('requests', 'expires_at', "expires_at TEXT NOT NULL DEFAULT ''");

  ensureColumn('request_apps', 'message', "message TEXT NOT NULL DEFAULT ''");
  ensureColumn('request_apps', 'updated_at', "updated_at TEXT NOT NULL DEFAULT ''");
  ensureColumn('request_apps', 'withdrawn_count', 'withdrawn_count INTEGER NOT NULL DEFAULT 0');

  db.exec('CREATE INDEX IF NOT EXISTS idx_req_status ON requests(status, service_date)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_app_request ON request_apps(request_id, status)');

  /* ---------------------------- 读模型 ---------------------------- */

  function priceLabel(cents) {
    if (cents === null || cents === undefined) return '';
    return String(cents / 100);
  }

  /** 公开视图：只有区县 + 模糊地点，永远不含详细地址 */
  function publicView(row) {
    return {
      id: row.id,
      serviceType: row.service_type,
      serviceLabel: SERVICE_TYPES[row.service_type] || row.service_type,
      serviceDate: row.service_date,
      startAt: row.start_at,
      endAt: row.end_at,
      district: row.district,
      areaText: row.area_text,
      price: priceLabel(row.price_cents),
      notes: row.notes,
      dogSize: row.dog_size || '',
      leashNote: row.leash_note || '',
      feedTimes: row.feed_times === null || row.feed_times === undefined ? null : Number(row.feed_times),
      portion: row.portion || '',
      handover: row.handover || '',
      status: row.status,
      applyCount: Number(row.apply_count || 0),
      petName: row.pet_name || '',
      species: row.species || '',
      publisher: row.publisher_name ? { nickname: row.publisher_name, avatarUrl: row.publisher_avatar || '' } : null,
      createdAt: row.created_at
    };
  }

  function loadRequest(id) {
    return db.prepare('SELECT * FROM requests WHERE id = ?').get(id);
  }

  function isParticipant(row, userId) {
    if (row.owner_id === userId) return 'owner';
    if (row.selected_provider_id && row.selected_provider_id === userId) return 'provider';
    return null;
  }

  function appCount(requestId) {
    return db.prepare(
      "SELECT COUNT(*) AS c FROM request_apps WHERE request_id = ? AND status IN ('pending','selected')"
    ).get(requestId).c;
  }

  function hasTable(name) {
    return Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  }

  function blockedPair(a, b) {
    if (!hasTable('blocks')) return false;
    return Boolean(db.prepare(
      `SELECT 1 AS x FROM blocks
        WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
    ).get(a, b, b, a));
  }

  /**
   * 写站内消息。dedupeKey 非空时由唯一索引兜底：同一事件重复触发只留一条（DEV07 去重）。
   * 写入失败（例如并发撞上唯一索引）不再抛出，事件本身仍以业务表为准。
   */
  function notify({ recipientId, type, relatedType, relatedId, payload, dedupeKey }) {
    if (!notifications) return;
    notifications.createNotification({ recipientId, type, relatedType, relatedId, payload, dedupeKey });
  }

  function recordEvent(requestId, type, actorId, idemKey, payload) {
    db.prepare(
      `INSERT INTO request_events (id, request_id, type, actor_id, idem_key, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `re_${crypto.randomBytes(6).toString('hex')}`,
      requestId,
      type,
      actorId,
      idemKey || null,
      JSON.stringify(payload || {}),
      nowIso()
    );
  }

  function ownerView(row) {
    return {
      ...publicView({ ...row, apply_count: appCount(row.id) }),
      address: vault.open(row.address_sealed || '') || row.address || '',
      selectedProviderId: row.selected_provider_id || null,
      version: Number(row.version || 1)
    };
  }

  /* ---------------------------- 发布 ---------------------------- */

  router.add('POST', '/api/requests', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    // 限制发布/禁言/封禁在服务端生效：客户端能力位只是提示
    if (safety && typeof safety.assertPublishAllowed === 'function') safety.assertPublishAllowed(user.id);
    const body = await readBody(ctx.req);
    const parsed = validatePublish(body);
    if (parsed.fields) {
      ctx.track('request_publish_fail', {
        service_type: typeof body.serviceType === 'string' ? body.serviceType : 'unknown',
        fail_code: 'VALIDATION_FAILED'
      }, { userId: user.id });
      throw new HttpError(400, 'VALIDATION_FAILED', '需求填写有误，请检查后重试', parsed.fields);
    }
    const v = parsed.value;

    const pet = db.prepare('SELECT * FROM pets WHERE id = ? AND deleted_at IS NULL').get(v.petId);
    if (!pet || pet.owner_id !== user.id) {
      throw new HttpError(400, 'VALIDATION_FAILED', '需求填写有误', { petId: '请选择自己的宠物' });
    }
    if (pet.state !== 'active') {
      throw new HttpError(400, 'VALIDATION_FAILED', '需求填写有误', { petId: '该宠物已归档，请先恢复' });
    }
    // 2 小时 / 30 天窗口用服务端时钟判定（客户端时间不可信）
    const now = nowMs();
    const fields = {};
    if (v.startMs < now + LEAD_MS) fields.startTime = '最早可预约 2 小时后';
    if (v.startMs > now + WINDOW_MS) fields.serviceDate = '最远可预约 30 天内';
    if (Object.keys(fields).length) {
      throw new HttpError(400, 'VALIDATION_FAILED', '需求填写有误，请检查后重试', fields);
    }

    const id = `rq_${crypto.randomBytes(6).toString('hex')}`;
    // 需求说明会出现在公开列表：走同一条文本检测，检测不可用时不发布
    if (safety && typeof safety.checkText === 'function' && v.notes) {
      const noteVerdict = await safety.checkText({ text: v.notes, userId: user.id, kind: 'request' });
      if (noteVerdict.blocked) {
        throw new HttpError(422, 'MODERATION_BLOCKED', '需求说明未通过审核', {
          notes: `说明含${noteVerdict.reason}内容`,
          appeal: true
        });
      }
    }
    tx(db, () => {
      db.prepare(
        `INSERT INTO requests (
           id, owner_id, pet_id, species, service_type, dog_size, leash_note, address,
           status, created_at, city, district, area_text, address_sealed, price_cents, notes,
           feed_times, portion, handover, service_date, start_at, end_at, version, updated_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'open', ?, '南宁', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(
        id, user.id, pet.id, pet.species, v.serviceType, v.dogSize || null, v.leashNote || null,
        nowIso(), v.district, v.areaText, vault.seal(v.address), v.priceCents, v.notes || '',
        v.feedTimes, v.portion || '', v.handover || '', v.serviceDate, v.startAt, v.endAt,
        nowIso(), new Date(v.startMs).toISOString()
      );
      recordEvent(id, 'published', user.id, null, { serviceType: v.serviceType });
    });

    ctx.track('request_publish_success', {
      service_type: v.serviceType,
      district: v.district,
      price_band: priceBand(v.priceCents)
    }, { userId: user.id, objectType: 'request', objectId: id });

    sendJson(ctx.res, 201, { request: ownerView(loadRequest(id)) });
  });

  /* ------------------------- 服务大厅（公开） ------------------------- */

  router.add('GET', '/api/services/requests', async (ctx) => {
    const type = ctx.query.get('type') || '';
    const district = ctx.query.get('district') || '';
    const cursor = ctx.query.get('cursor') || '';
    const limit = Math.min(Number(ctx.query.get('limit') || 20) || 20, 50);

    const where = ["r.status = 'open'", "r.service_date >= ?"];
    const args = [new Date(nowMs() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)];
    if (type) { where.push('r.service_type = ?'); args.push(type); }
    if (district) { where.push('r.district = ?'); args.push(district); }
    if (cursor) {
      const [at, id] = cursor.split('|');
      if (at && id) {
        where.push('(r.created_at < ? OR (r.created_at = ? AND r.id < ?))');
        args.push(at, at, id);
      }
    }

    const rows = db.prepare(
      `SELECT r.*, p.name AS pet_name,
              u.nickname AS publisher_name, u.avatar_url AS publisher_avatar,
              (SELECT COUNT(*) FROM request_apps a WHERE a.request_id = r.id AND a.status IN ('pending','selected')) AS apply_count
         FROM requests r
         LEFT JOIN pets p ON p.id = r.pet_id
         LEFT JOIN users u ON u.id = r.owner_id
        WHERE ${where.join(' AND ')}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ?`
    ).all(...args, limit);

    const items = rows.map(publicView);
    const last = items[items.length - 1];
    sendJson(ctx.res, 200, {
      items,
      nextCursor: items.length === limit && last ? `${last.createdAt}|${last.id}` : null
    });
  });

  router.add('GET', '/api/services/requests/:id', async (ctx) => {
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    let viewer = null;
    try { viewer = authenticate(db, ctx.req).user; } catch { viewer = null; }
    const role = viewer ? isParticipant(row, viewer.id) : null;

    const payload = { request: publicView({ ...row, apply_count: appCount(row.id) }), viewer: role || 'guest' };
    // 详情页与独立地址接口同源：都由 address-access 按当前授权决定可见字段
    if (role) payload.address = addressAccess.view(row, role);
    // 发布方在自己的需求详情里可以直接看到完整地址与选人进度
    if (role === 'owner') {
      payload.request.address = payload.address.address;
      payload.request.version = Number(row.version || 1);
      payload.request.selectedProviderId = row.selected_provider_id || null;
    }
    sendJson(ctx.res, 200, payload);
  });

  /* ---------------------------- 申请 ---------------------------- */

  router.add('POST', '/api/requests/:id/applications', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    if (row.owner_id === user.id) {
      throw new HttpError(403, 'SELF_APPLY', '不能申请自己发布的需求');
    }
    if (row.status !== OPEN) {
      throw new HttpError(409, 'REQUEST_STATE_CHANGED', '需求状态已变化', { status: row.status });
    }
    if (blockedPair(user.id, row.owner_id)) {
      throw new HttpError(403, 'BLOCKED', '无法申请该需求');
    }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) throw new HttpError(400, 'VALIDATION_FAILED', '请填写意向说明', { message: '请填写意向说明' });
    if (charLength(message) > 300) {
      throw new HttpError(400, 'VALIDATION_FAILED', '意向说明最多 300 个字', { message: '意向说明最多 300 个字' });
    }

    const existing = db.prepare('SELECT * FROM request_apps WHERE request_id = ? AND applicant_id = ?')
      .get(row.id, user.id);
    let appId;
    tx(db, () => {
      if (!existing) {
        appId = `ap_${crypto.randomBytes(6).toString('hex')}`;
        db.prepare(
          `INSERT INTO request_apps (id, request_id, applicant_id, status, message, created_at, updated_at, withdrawn_count)
           VALUES (?, ?, ?, 'pending', ?, ?, ?, 0)`
        ).run(appId, row.id, user.id, message, nowIso(), nowIso());
      } else if (existing.status === 'withdrawn' && Number(existing.withdrawn_count) <= 1) {
        appId = existing.id;
        db.prepare(
          "UPDATE request_apps SET status = 'pending', message = ?, updated_at = ? WHERE id = ?"
        ).run(message, nowIso(), existing.id);
      } else if (existing.status === 'withdrawn') {
        throw new HttpError(409, 'REAPPLY_LIMIT', '该需求已撤回并重新申请过，不能再申请');
      } else {
        throw new HttpError(409, 'ALREADY_APPLIED', '你已申请过该需求');
      }
      notify({
        recipientId: row.owner_id,
        type: 'application_received',
        relatedType: 'request',
        relatedId: row.id,
        payload: { requestId: row.id, applicationId: appId },
        dedupeKey: `apply:${row.id}:${appId}`
      });
      recordEvent(row.id, 'applied', user.id, null, { applicationId: appId });
    });

    const app = db.prepare('SELECT * FROM request_apps WHERE id = ?').get(appId);
    ctx.track('application_submit_success', {
      response_seconds: Math.max(0, Math.round((nowMs() - Date.parse(row.created_at)) / 1000))
    }, { userId: user.id, objectType: 'request', objectId: row.id });
    sendJson(ctx.res, 201, {
      application: {
        id: app.id,
        requestId: app.request_id,
        status: app.status,
        message: app.message,
        createdAt: app.created_at
      },
      applyCount: appCount(row.id)
    });
  });

  router.add('DELETE', '/api/requests/:id/applications', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    const app = db.prepare('SELECT * FROM request_apps WHERE request_id = ? AND applicant_id = ?')
      .get(row.id, user.id);
    if (!app) throw new HttpError(404, 'APPLICATION_NOT_FOUND', '没有找到申请');
    if (app.status !== 'pending') {
      throw new HttpError(409, 'APPLICATION_STATE_CHANGED', '该申请当前不可撤回', { status: app.status });
    }
    tx(db, () => {
      db.prepare(
        "UPDATE request_apps SET status = 'withdrawn', withdrawn_count = withdrawn_count + 1, updated_at = ? WHERE id = ?"
      ).run(nowIso(), app.id);
      recordEvent(row.id, 'withdrawn', user.id, null, { applicationId: app.id });
    });
    sendJson(ctx.res, 200, { ok: true, applicationId: app.id, status: 'withdrawn' });
  });

  router.add('GET', '/api/applications/mine', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare(
      `SELECT a.*, r.service_type, r.district, r.area_text, r.service_date, r.price_cents, r.status AS request_status
         FROM request_apps a JOIN requests r ON r.id = a.request_id
        WHERE a.applicant_id = ?
        ORDER BY a.created_at DESC`
    ).all(user.id);
    sendJson(ctx.res, 200, {
      items: rows.map((a) => ({
        id: a.id,
        requestId: a.request_id,
        status: a.status,
        message: a.message,
        createdAt: a.created_at,
        request: {
          serviceType: a.service_type,
          serviceLabel: SERVICE_TYPES[a.service_type] || a.service_type,
          district: a.district,
          areaText: a.area_text,
          serviceDate: a.service_date,
          price: priceLabel(a.price_cents),
          status: a.request_status
        }
      }))
    });
  });

  /* --------------------- 发布方：申请列表与选人 --------------------- */

  router.add('GET', '/api/requests/:id/applications', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    if (row.owner_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '只有发布方可以查看申请人');

    const rows = db.prepare(
      `SELECT a.*, u.nickname, u.avatar_url
         FROM request_apps a LEFT JOIN users u ON u.id = a.applicant_id
        WHERE a.request_id = ?
        ORDER BY a.created_at ASC`
    ).all(row.id);

    const items = rows.map((a) => {
      const completed = db.prepare(
        "SELECT COUNT(*) AS c FROM requests WHERE selected_provider_id = ? AND status = 'completed'"
      ).get(a.applicant_id).c;
      return {
        id: a.id,
        applicantId: a.applicant_id,
        nickname: a.nickname || '邻居',
        avatarUrl: a.avatar_url || '',
        status: a.status,
        message: a.message,
        createdAt: a.created_at,
        stats: { completedCount: completed, goodRate: '暂无记录', sampleSmall: completed < 5 }
      };
    });
    sendJson(ctx.res, 200, { request: { id: row.id, status: row.status, version: Number(row.version || 1) }, items });
  });

  router.add('POST', '/api/requests/:id/select', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const body = await readBody(ctx.req);
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    if (row.owner_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '只有发布方可以选人');

    const idemKey = typeof body.idemKey === 'string' && body.idemKey.trim() ? body.idemKey.trim().slice(0, 64) : null;

    // 幂等重放：同一个键重复提交返回同一结果，不产生第二次选人
    if (idemKey) {
      const seen = db.prepare('SELECT * FROM request_events WHERE request_id = ? AND idem_key = ?').get(row.id, idemKey);
      if (seen) {
        const fresh = loadRequest(row.id);
        sendJson(ctx.res, 200, {
          request: ownerView(fresh),
          selectedProviderId: fresh.selected_provider_id,
          replayed: true
        });
        return;
      }
    }

    const appId = typeof body.applicationId === 'string' ? body.applicationId : '';
    const application = appId
      ? db.prepare('SELECT * FROM request_apps WHERE id = ?').get(appId)
      : null;

    const expectVersion = body.version === undefined ? null : Number(body.version);

    const result = tx(db, () => {
      const current = loadRequest(row.id);
      if (current.status === CONFIRMED) {
        throw new HttpError(409, 'REQUEST_ALREADY_SELECTED', '需求已被选定', {
          selectedProviderId: current.selected_provider_id
        });
      }
      if (current.status !== OPEN) {
        throw new HttpError(409, 'REQUEST_STATE_CHANGED', '需求状态已变化', { status: current.status });
      }
      if (current.status === OPEN && current.selected_provider_id) {
        throw new HttpError(409, 'REQUEST_ALREADY_SELECTED', '需求已被选定');
      }
      if (!application || application.request_id !== current.id) {
        throw new HttpError(404, 'APPLICATION_NOT_FOUND', '申请不存在');
      }
      if (application.status !== 'pending') {
        throw new HttpError(409, 'APPLICATION_STATE_CHANGED', '该申请当前不可选中', { status: application.status });
      }
      if (expectVersion !== null && Number(current.version || 1) !== expectVersion) {
        throw new HttpError(409, 'VERSION_CONFLICT', '需求已被更新，请刷新后重试', {
          version: Number(current.version || 1)
        });
      }

      // 条件更新：只有仍在待接单且版本一致时才会成功，第二个请求天然失败
      const info = db.prepare(
        `UPDATE requests
            SET status = 'confirmed', selected_provider_id = ?, version = version + 1, updated_at = ?
          WHERE id = ? AND status = 'open' AND version = ?`
      ).run(application.applicant_id, nowIso(), current.id, Number(current.version || 1));
      if (Number(info.changes || 0) !== 1) {
        throw new HttpError(409, 'REQUEST_ALREADY_SELECTED', '需求已被选定');
      }

      db.prepare("UPDATE request_apps SET status = 'selected', updated_at = ? WHERE id = ?")
        .run(nowIso(), application.id);

      const losers = db.prepare(
        "SELECT * FROM request_apps WHERE request_id = ? AND id <> ? AND status = 'pending'"
      ).all(current.id, application.id);
      db.prepare(
        "UPDATE request_apps SET status = 'not_selected', updated_at = ? WHERE request_id = ? AND id <> ? AND status = 'pending'"
      ).run(nowIso(), current.id, application.id);

      recordEvent(current.id, 'selected', user.id, idemKey, {
        applicationId: application.id,
        providerId: application.applicant_id
      });

      // 选人成功即通知被选中者；未中选者各一条，每单一次
      notify({
        recipientId: application.applicant_id,
        type: 'application_selected',
        relatedType: 'request',
        relatedId: current.id,
        payload: { requestId: current.id, orderId: current.id, applicationId: application.id, serviceType: current.service_type },
        dedupeKey: `selected:${current.id}`
      });
      for (const loser of losers) {
        notify({
          recipientId: loser.applicant_id,
          type: 'application_not_selected',
          relatedType: 'request',
          relatedId: current.id,
          payload: { requestId: current.id, applicationId: loser.id },
          dedupeKey: `not_selected:${current.id}:${loser.id}`
        });
      }

      return { providerId: application.applicant_id, rejected: losers.length };
    });

    const appTotal = db.prepare(
      "SELECT COUNT(*) AS c FROM request_apps WHERE request_id = ? AND status != 'withdrawn'"
    ).get(row.id).c;
    ctx.track('provider_select_success', {
      application_count: appTotal,
      publish_seconds: Math.max(0, Math.round((nowMs() - Date.parse(row.created_at)) / 1000))
    }, { userId: user.id, objectType: 'request', objectId: row.id });
    ctx.track('request_state_change', {
      from_state: 'open', to_state: 'confirmed', actor_role: 'owner'
    }, { userId: user.id, objectType: 'request', objectId: row.id });

    sendJson(ctx.res, 200, {
      request: ownerView(loadRequest(row.id)),
      selectedProviderId: result.providerId,
      rejectedCount: result.rejected,
      replayed: false
    });
  });

  /* ------------------------- 地址与关闭 ------------------------- */

  router.add('GET', '/api/requests/:id/address', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    const role = isParticipant(row, user.id);
    // 保留 #4 的路由名，语义收敛为 #5 的统一授权：中选不等于可读门牌
    const view = addressAccess.read(row, role);
    sendJson(ctx.res, 200, {
      requestId: view.orderId,
      level: view.level,
      district: view.district,
      areaText: view.areaText,
      address: view.address,
      canRead: view.canRead,
      code: view.code,
      notice: view.notice
    }, { 'cache-control': 'no-store' });
  });

  // 路径避开 /api/requests/:id 的匹配位（#2 已占用该前缀）
  router.add('GET', '/api/my/requests', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const rows = db.prepare(
      'SELECT * FROM requests WHERE owner_id = ? ORDER BY created_at DESC'
    ).all(user.id);
    sendJson(ctx.res, 200, {
      items: rows.map((r) => ({
        ...publicView({ ...r, apply_count: appCount(r.id) }),
        selectedProviderId: r.selected_provider_id || null
      }))
    });
  });

  router.add('POST', '/api/requests/:id/close', async (ctx) => {
    const { user } = authenticate(db, ctx.req);
    const row = loadRequest(ctx.params.id);
    if (!row) throw new HttpError(404, 'REQUEST_NOT_FOUND', '需求不存在');
    if (row.owner_id !== user.id) throw new HttpError(403, 'FORBIDDEN', '只有发布方可以关闭需求');
    if (row.status === CONFIRMED) {
      throw new HttpError(409, 'NEED_CONSENT', '已确认的需求需双方同意后取消');
    }
    if (row.status !== OPEN) {
      throw new HttpError(409, 'REQUEST_STATE_CHANGED', '需求状态已变化', { status: row.status });
    }
    tx(db, () => {
      db.prepare("UPDATE requests SET status = 'cancelled', cancelled_at = ?, version = version + 1, updated_at = ? WHERE id = ?")
        .run(nowIso(), nowIso(), row.id);
      db.prepare(
        "UPDATE request_apps SET status = 'withdrawn', updated_at = ? WHERE request_id = ? AND status = 'pending'"
      ).run(nowIso(), row.id);
      recordEvent(row.id, 'closed', user.id, null, {});
    });
    ctx.track('request_state_change', {
      from_state: 'open', to_state: 'cancelled', actor_role: 'owner'
    }, { userId: user.id, objectType: 'request', objectId: row.id });
    sendJson(ctx.res, 200, { request: ownerView(loadRequest(row.id)) });
  });

  /* 站内通知的读写统一由 notifications.js 提供（DEV07），本单只负责事件写入 */

  return { readSealedAddress: (sealed) => vault.open(sealed) };
}

module.exports = { registerRequests, readSealedAddress, SERVICE_TYPES, DISTRICTS };
