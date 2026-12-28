const AiraloException = require("../exceptions/AiraloException");
const { ENDPOINTS } = require("../constants/ApiConstants");
class NotificationService {
  constructor(config, client, token) {
    this.base = config.getUrl();
    this.client = client;
    this.headers = [`Authorization: Bearer ${token}`];
  }
  async getNotifications() {
    const result = await this.client
      .setHeaders(this.headers)
      .get(this.base + ENDPOINTS.NOTIFICATIONS + "/opt-in");
    const items = result?.data?.notification ?? result?.data;
    return (Array.isArray(items) ? items : [items]).filter(
      (item) => item?.type && item.contact_point,
    );
  }
  validate(type, url) {
    if (!["webhook_low_data", "webhook_credit_limit"].includes(type))
      throw new AiraloException("Invalid notification type");
    if (url !== undefined && new URL(url).protocol !== "https:")
      throw new AiraloException("HTTPS required");
  }
  async subscribeNotification(type, url) {
    this.validate(type, url || "");
    return this.client
      .setHeaders(this.headers)
      .post(this.base + ENDPOINTS.NOTIFICATIONS + "/opt-in", {
        type,
        webhook_url: url,
        ...(type === "webhook_credit_limit"
          ? { levels: [50, 70, 80, 90] }
          : {}),
      });
  }
  async unsubscribeNotification(type) {
    this.validate(type);
    return this.client
      .setHeaders(this.headers)
      .post(this.base + ENDPOINTS.NOTIFICATIONS + "/opt-out", { type });
  }
  async simulateNotification(type, url, iccid) {
    this.validate(type, url || "");
    if (!/^\d{16,22}$/.test(iccid)) throw new AiraloException("Invalid ICCID");
    return this.client
      .setHeaders(this.headers)
      .post(this.base + ENDPOINTS.SIMULATOR, {
        webhook_url: url,
        iccid,
        ...(type === "webhook_credit_limit"
          ? { event: "credit_limit_notification", level: 90 }
          : { event: "low_data_notification", type: "data_90" }),
      });
  }
}
module.exports = NotificationService;
