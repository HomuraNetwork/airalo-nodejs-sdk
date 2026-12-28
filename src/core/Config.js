const API_CONSTANTS = require("../constants/ApiConstants");
const SDK_CONSTANTS = require("../constants/SdkConstants");
const AiraloException = require("../exceptions/AiraloException");

class Config {
  static MANDATORY_CONFIG_KEYS = ["client_id", "client_secret"];

  static DEFAULT_HEADERS = [
    `airalo-nodejs-sdk: ${SDK_CONSTANTS.VERSION}`,
    "Content-Type: application/json",
  ];

  constructor(data) {
    this.validate(data);
  }

  get(key, defaultValue = null) {
    return this.data[key] ?? defaultValue;
  }

  getConfig() {
    return this.data;
  }

  getCredentials(asString = false) {
    const credentials = {
      client_id: this.data.client_id,
      client_secret: this.data.client_secret,
    };

    return asString ? new URLSearchParams(credentials).toString() : credentials;
  }

  getEnvironment() {
    return this.data.env;
  }

  getUrl() {
    return API_CONSTANTS.BASE_URL.production;
  }

  getHttpHeaders() {
    const headers = this.data.http_headers ?? [];
    const language = headers.some((header) =>
      /^accept-language\s*:/i.test(header.trim()),
    )
      ? []
      : ["Accept-Language: en"];
    return [...Config.DEFAULT_HEADERS, ...language, ...headers];
  }

  validate(data) {
    if (!data) {
      throw new AiraloException("Config data is not provided");
    }

    try {
      this.data =
        typeof data !== "object"
          ? JSON.parse(JSON.stringify(data))
          : { ...data };
    } catch (error) {
      throw new AiraloException(
        `Invalid config data provided, error: ${error.message}`,
      );
    }

    if (!this.data || Object.keys(this.data).length === 0) {
      throw new AiraloException(
        "Invalid config data provided, empty configuration",
      );
    }

    const configKeys = Object.keys(this.data);

    for (const key of Config.MANDATORY_CONFIG_KEYS) {
      if (
        !configKeys.includes(key) ||
        typeof this.data[key] !== "string" ||
        this.data[key].trim() === ""
      ) {
        throw new AiraloException(
          `Mandatory field '${key}' is missing in the provided config data`,
        );
      }
    }

    for (const [name, min, max] of [
      ["tokenTimeoutSeconds", 1, 2147483],
      ["tokenCacheRecheckSeconds", 0, 86400],
      ["tokenRefreshSeconds", 0, 86400],
      ["tokenCacheTimeoutMs", 1, 2147483647],
      ["usagePerSecond", 1, SDK_CONSTANTS.USAGE_PER_SECOND],
      ["pibPerSecond", 1, 60],
    ]) {
      const value = this.data[name];
      if (
        value !== undefined &&
        (!Number.isSafeInteger(value) || value < min || value > max)
      )
        throw new AiraloException("Invalid " + name);
    }
    if (
      this.data.authSignal != null &&
      !(this.data.authSignal instanceof AbortSignal)
    )
      throw new AiraloException("Invalid authSignal");
    const cache = this.data.tokenCache;
    if (
      cache &&
      (typeof cache.read !== "function" || typeof cache.update !== "function")
    )
      throw new AiraloException("Invalid tokenCache");
    this.data.env = "production";

    if (this.data.http_headers !== undefined) {
      if (!Array.isArray(this.data.http_headers)) {
        throw new AiraloException("HTTP headers must be an array");
      }

      for (const header of this.data.http_headers) {
        if (typeof header !== "string" || !header.includes(":")) {
          throw new AiraloException(
            'Invalid HTTP header format. Must be "key: value"',
          );
        }
      }
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(this.data.client_id)) {
      throw new AiraloException("Invalid client_id format");
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(this.data.client_secret)) {
      throw new AiraloException("Invalid client_secret format");
    }
  }
}

module.exports = Config;
