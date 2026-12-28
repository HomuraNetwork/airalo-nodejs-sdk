const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");

class InstallationInstructionsService {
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

  async getInstructions(params = {}) {
    const url = this.buildUrl(params);

    // Installation payloads include secrets and must not be written to the disk cache.
    const result = await this.httpClient
      .setHeaders([
        "Content-Type: application/json",
        `Authorization: Bearer ${this.accessToken}`,
        `Accept-Language: ${params.language || "en"}`,
      ])
      .get(url);
    return result?.data ? result : null;
  }

  buildUrl(params) {
    if (!params.iccid) {
      throw new AiraloException('The parameter "iccid" is required.');
    }

    if (typeof params.iccid !== "string" || !/^\d{16,22}$/.test(params.iccid))
      throw new AiraloException("Invalid ICCID");
    const { iccid } = params;
    return `${this.baseUrl}${API_CONSTANTS.ENDPOINTS.SIMS}/${iccid}/${API_CONSTANTS.ENDPOINTS.INSTRUCTIONS_SLUG}`;
  }
}

module.exports = InstallationInstructionsService;
