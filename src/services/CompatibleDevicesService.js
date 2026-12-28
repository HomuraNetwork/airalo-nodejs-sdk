const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");

class CompatibleDevicesService {
  async checkDevice(model) {
    if (typeof model !== "string" || !model.trim() || model.length > 100)
      throw new AiraloException("Invalid device model");
    const result = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .post(this.baseUrl + API_CONSTANTS.ENDPOINTS.CHECK_DEVICE, {
        model: model.trim(),
      });
    if (typeof result?.data?.supported !== "boolean")
      throw new AiraloException("Invalid compatibility result");
    return result.data.supported;
  }

  constructor(config, httpClient, accessToken) {
    if (!accessToken) {
      throw new AiraloException(
        "Invalid access token please check your credentials",
      );
    }

    this.config = config;
    this.httpClient = httpClient;
    this.accessToken = accessToken;
    this.baseUrl = this.config.getUrl();
  }

  async getCompatibleDevices() {
    const url = this.buildUrl();

    const response = await this.httpClient
      .setHeaders([
        "Content-Type: application/json",
        `Authorization: Bearer ${this.accessToken}`,
      ])
      .get(url);

    return response?.data ? response : null;
  }

  buildUrl() {
    return `${this.baseUrl}${API_CONSTANTS.ENDPOINTS.COMPATIBLE_DEVICES_SLUG}`;
  }
}

module.exports = CompatibleDevicesService;
