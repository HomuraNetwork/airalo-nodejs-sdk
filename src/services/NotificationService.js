const { NOTIFICATION_LEVELS } = require("../constants/SdkConstants");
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
    if (
      !["webhook_low_data", "webhook_credit_limit", "async_orders"].includes(
        type,
      )
    )
      throw new AiraloException("Invalid notification type");
    if (url !== undefined) {
      try {
        if (new URL(url).protocol === "https:") return;
      } catch {
        /* invalid URL */
      }
      throw new AiraloException("HTTPS required");
    }
  }
  async subscribeNotification(type, url) {
    this.validate(type, url || "");
    return this.client
      .setHeaders(this.headers)
      .post(this.base + ENDPOINTS.NOTIFICATIONS + "/opt-in", {
        type,
        webhook_url: url,
        ...(type === "webhook_credit_limit"
          ? { levels: NOTIFICATION_LEVELS }
          : {}),
      });
  }
  async unsubscribeNotification(type) {
    this.validate(type);
    return this.client
      .setHeaders(this.headers)
      .post(this.base + ENDPOINTS.NOTIFICATIONS + "/opt-out", { type });
  }
  async simulateNotification(type, url, iccid, variant) {
    this.validate(type, url);
    if (
      iccid !== undefined &&
      (typeof iccid !== "string" || !/^\d{16,22}$/.test(iccid))
    )
      throw new AiraloException("Invalid ICCID");
    const payload = { webhook_url: url, iccid };
    if (type === "webhook_low_data") {
      payload.event = "low_data_notification";
      payload.type = variant ?? "data_90";
      if (
        !["data_75", "data_90", "expire_1", "expire_3"].includes(payload.type)
      )
        throw new AiraloException("Invalid notification subtype");
    } else if (type === "webhook_credit_limit") {
      payload.event = "credit_limit_notification";
      payload.level = variant ?? 90;
      if (!NOTIFICATION_LEVELS.includes(payload.level))
        throw new AiraloException("Invalid notification level");
    } else {
      payload.event = "async_order_notification";
    }
    return this.client
      .setHeaders(this.headers)
      .post(this.base + ENDPOINTS.SIMULATOR, payload);
  }
}
module.exports = NotificationService;
