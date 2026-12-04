/* 模拟微信授权登录：游客触发写操作后进入，允许则回原页，拒绝不提交 */
(function () {
  const A = window.App;
  const { Router, esc, go } = A;

  Router.add('/login', ctx => {
    const next = ctx.query.next ? decodeURIComponent(ctx.query.next) : '/home';
    const why = ctx.query.why || '继续操作';
    const target = next.replace(/^#/, '');
    return {
      cls: 'no-tab',
      html: `
      <div style="min-height:100%;display:flex;flex-direction:column;justify-content:center;padding:0 6px 60px">
        <div class="card solid pop" style="padding:26px 22px 22px;text-align:center">
          <div style="width:56px;height:56px;margin:0 auto;border-radius:18px;background:linear-gradient(140deg,#F2A468,#D2693A);display:grid;place-items:center;color:#FFF8F1;box-shadow:0 16px 30px -16px rgba(198,110,58,.9)">
            <svg width="28" height="28" viewBox="0 0 20 20" fill="none">
              <ellipse cx="6.8" cy="6.6" rx="1.8" ry="2.2" fill="currentColor"/>
              <ellipse cx="12.4" cy="5.9" rx="1.7" ry="2.1" fill="currentColor"/>
              <ellipse cx="15.6" cy="9.4" rx="1.55" ry="1.9" fill="currentColor"/>
              <ellipse cx="3.9" cy="10.2" rx="1.55" ry="1.9" fill="currentColor"/>
              <path d="M9.7 10.6c2.5 0 4.6 1.6 4.6 3.8 0 1.5-1.1 2.4-2.6 2.4-.9 0-1.3-.4-1.9-.4s-1 .4-1.9.4c-1.5 0-2.6-.9-2.6-2.4 0-2.2 2.1-3.8 4.4-3.8z" fill="currentColor"/>
            </svg>
          </div>
          <h2 style="margin-top:18px;font-size:18px;font-weight:700;letter-spacing:.5px;color:#3F2E22">宠爪日常</h2>
          <p style="margin-top:8px;font-size:12.5px;line-height:1.65;color:var(--dim);letter-spacing:.2px">
            申请获取你的昵称与头像<br>用于「${esc(why)}」
          </p>
          <button class="cta" data-act="allowLogin" data-next="${esc(next)}">允许</button>
          <button class="cta" data-act="denyLogin" data-next="${esc(target)}"
            style="margin-top:10px;background:none;color:var(--ink-2);box-shadow:inset 0 0 0 1px rgba(122,88,58,.14)">拒绝</button>
          <p class="legal">仅使用微信授权登录，不收集手机号与实名信息</p>
        </div>
      </div>`,
      title: '登录'
    };
  }, { noTab: true });

  A.action('allowLogin', d => {
    A.S.state.session.loggedIn = true;
    A.S.state.session.userId = 'u_me';
    A.save();
    A.Shell.demo();
    const next = d.next || '/home';
    go(next, true);
    A.toast('已登录 · 小满');
  });

  A.action('denyLogin', d => {
    A.S.state.pendingReopen = null;
    A.save();
    go(d.next || '/home', true);
    A.toast('已取消，未提交');
  });
})();
