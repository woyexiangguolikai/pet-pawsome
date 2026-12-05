/**
 * 接口地址。开发者工具里需勾选「不校验合法域名」；
 * 真机联调须换成已在小程序后台配置的 https 域名。
 */
module.exports = {
  apiBase: 'http://127.0.0.1:8787',
  version: '1.0.0',
  /**
   * 订阅消息模板 ID。留空表示未开通微信订阅消息：授权入口会提示只发站内消息。
   * 上线前按小程序后台的模板 ID 填写，且必须与 server 的 WX_TEMPLATE_* 一致。
   */
  subscribeTmplIds: []
};
