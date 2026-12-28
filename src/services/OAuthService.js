const { createHash } = require("node:crypto");
const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");
const {
  TOKEN_TTL_SECONDS,
  TOKEN_REFRESH_SECONDS,
} = require("../constants/SdkConstants");

const sessions = new Map();

class OAuthService {
  constructor(config, httpClient, signature) {
    this.config = config;
    this.httpClient = httpClient;
    this.signature = signature;
    this.payload = {
      ...config.getCredentials(),
      grant_type: "client_credentials",
    };
    this.key = createHash("sha256")
      .update(JSON.stringify([config.getUrl(), this.payload]))
      .digest("hex");
  }

  async getAccessToken() {
    const session = sessions.get(this.key);
    if (session?.pending) return (await session.pending).token;
    if (session?.expiresAt > Date.now()) return session.token;

    const pending = this.authenticate();
    sessions.set(this.key, { pending });
    try {
      const entry = await pending;
      sessions.set(this.key, entry);
      const { key } = this;
      const timer = setTimeout(
        () => {
          if (sessions.get(key) === entry) sessions.delete(key);
        },
        Math.max(0, entry.expiresAt - Date.now()),
      );
      timer.unref();
      return entry.token;
    } catch (error) {
      sessions.delete(this.key);
      throw error;
    }
  }

  invalidate(token) {
    if (sessions.get(this.key)?.token === token) sessions.delete(this.key);
  }

  async authenticate() {
    const response = await this.httpClient
      .setHeaders([
        `airalo-signature: ${this.signature.getSignature(this.payload)}`,
      ])
      .post(this.config.getUrl() + API_CONSTANTS.ENDPOINTS.TOKEN, this.payload);
    const { access_token: token, expires_in: seconds = TOKEN_TTL_SECONDS } =
      response?.data ?? {};
    if (typeof token !== "string" || !token.trim())
      throw new AiraloException("Access token not found in response");
    const ttl = Math.min(Number(seconds), TOKEN_TTL_SECONDS);
    if (!Number.isFinite(ttl) || ttl <= 0)
      throw new AiraloException("Invalid access token expiry");
    return {
      token,
      expiresAt:
        Date.now() + (ttl - Math.min(TOKEN_REFRESH_SECONDS, ttl / 10)) * 1000,
    };
  }
}

module.exports = OAuthService;
