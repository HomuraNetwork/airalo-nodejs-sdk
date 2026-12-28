const { createHash } = require("node:crypto");
const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");
const {
  TOKEN_TTL_SECONDS,
  TOKEN_REFRESH_SECONDS,
} = require("../constants/SdkConstants");

const stores = new WeakMap();
const sessions = new Map();
const fingerprint = (token) => createHash("sha256").update(token).digest("hex");
function validateRecord(entry) {
  if (entry == null) return null;
  if (entry.retryAt !== undefined && !Number.isFinite(entry.retryAt))
    throw new Error("Invalid cooldown");
  if (!entry.token && entry.retryAt) return { retryAt: entry.retryAt };
  if (
    typeof entry.token !== "string" ||
    !entry.token.trim() ||
    !Number.isFinite(entry.refreshAt) ||
    !Number.isFinite(entry.expiresAt) ||
    entry.refreshAt > entry.expiresAt ||
    entry.expiresAt > Date.now() + TOKEN_TTL_SECONDS * 1000
  )
    throw new Error("Invalid token record");
  return entry;
}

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

    this.adapter = config.get("tokenCache");
    if (this.adapter && !stores.has(this.adapter))
      stores.set(this.adapter, new Map());
    this.sessions = this.adapter ? stores.get(this.adapter) : sessions;
  }

  session() {
    if (!this.sessions.has(this.key))
      this.sessions.set(this.key, { rejected: new Set() });
    return this.sessions.get(this.key);
  }

  usable(entry) {
    return (
      entry?.expiresAt > Date.now() &&
      !this.session().rejected.has(fingerprint(entry.token))
    );
  }

  current(token) {
    const { entry } = this.session();
    return entry?.token === token && this.usable(entry);
  }

  async getAccessToken() {
    const state = this.session();
    if (state.pending) return state.pending;
    if (state.failure?.retryAt > Date.now()) throw state.failure;
    if (
      !this.adapter &&
      this.usable(state.entry) &&
      state.entry.refreshAt > Date.now()
    )
      return state.entry.token;
    state.pending = this.resolveToken(state);
    try {
      return await state.pending;
    } finally {
      delete state.pending;
      this.scheduleCleanup(state);
    }
  }

  scheduleCleanup(state) {
    clearTimeout(state.timer);
    const until = Math.max(
      state.entry?.expiresAt || 0,
      state.entry?.retryAt || 0,
      state.failure?.retryAt || 0,
      state.rejectUntil || 0,
    );
    state.timer = setTimeout(
      () => {
        if (!state.pending && this.sessions.get(this.key) === state) {
          if (Date.now() < until) this.scheduleCleanup(state);
          else this.sessions.delete(this.key);
        }
      },
      Math.min(86400000, Math.max(0, until - Date.now())),
    ).unref();
  }

  async access(work) {
    const controller = new AbortController();
    let timer;
    try {
      return validateRecord(
        await Promise.race([
          work(controller.signal),
          new Promise((resolve, reject) => {
            timer = setTimeout(
              () => {
                controller.abort();
                reject(new Error("Timeout"));
              },
              this.config.get("tokenCacheTimeoutMs", 130000),
            );
          }),
        ]),
      );
    } catch {
      const error = Object.assign(
        new AiraloException("Token cache unavailable"),
        { code: "AUTH_CACHE", retryAt: Date.now() + 60000 },
      );
      this.session().failure = error;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveToken(state) {
    const { adapter, key } = this;
    let failure;
    const refresh = async (entry, signal) => {
      if (
        entry?.retryAt > Date.now() ||
        (this.usable(entry) && entry.refreshAt > Date.now())
      )
        return entry;
      signal?.throwIfAborted();
      try {
        const next = await this.authenticate(signal);
        if (!this.usable(next))
          throw new AiraloException("Expired or rejected access token");
        return next;
      } catch (error) {
        failure = error;
        const status = error.statusCode;
        const transient = !status || status === 429 || status >= 500;
        error.code =
          status === 429
            ? "AUTH_RATE_LIMIT"
            : status
              ? "AUTH_REJECTED"
              : error.code || "AUTH_NETWORK";
        if (
          error instanceof AiraloException &&
          !status &&
          error.code === "AUTH_NETWORK"
        ) {
          error.code = "AUTH_INVALID";
          error.retryAt = Date.now();
          return null;
        }
        error.retryAt ??= Date.now() + (status ? 60000 : 5000);
        return {
          ...(transient && this.usable(entry) ? entry : {}),
          retryAt: error.retryAt,
        };
      }
    };
    let { entry } = state;
    if (adapter) {
      entry = await this.access((signal) => adapter.read(key, signal));
      if (
        !(entry?.retryAt > Date.now()) &&
        !(this.usable(entry) && entry.refreshAt > Date.now())
      )
        entry = await this.access((signal) =>
          adapter.update(
            key,
            (latest) => refresh(validateRecord(latest), signal),
            signal,
          ),
        );
    } else entry = await refresh(entry);
    state.entry = entry;
    if (this.usable(entry)) return entry.token;
    if (failure) throw failure;
    throw Object.assign(new AiraloException("Authentication unavailable"), {
      code: "AUTH_COOLDOWN",
      retryAt: entry?.retryAt || Date.now(),
    });
  }

  async invalidate(token) {
    const state = this.session();
    state.rejected.add(fingerprint(token));
    state.rejectUntil = Date.now() + TOKEN_TTL_SECONDS * 1000;
    const remove = (entry) =>
      entry?.token === token
        ? entry.retryAt
          ? { retryAt: entry.retryAt }
          : null
        : entry;
    state.entry = remove(state.entry);
    this.scheduleCleanup(state);
    if (this.adapter)
      await this.access((signal) =>
        this.adapter.update(
          this.key,
          async (entry) => remove(validateRecord(entry)),
          signal,
        ),
      );
  }

  async authenticate(signal) {
    const start = Date.now();
    const response = await this.httpClient
      .setHeaders([
        `airalo-signature: ${this.signature.getSignature(this.payload)}`,
      ])
      .post(
        this.config.getUrl() + API_CONSTANTS.ENDPOINTS.TOKEN,
        this.payload,
        signal,
      );
    const { access_token: token, expires_in: seconds = TOKEN_TTL_SECONDS } =
      response?.data ?? {};
    if (typeof token !== "string" || !token.trim())
      throw new AiraloException("Access token not found in response");
    const ttl = Math.min(Number(seconds), TOKEN_TTL_SECONDS);
    if (!Number.isFinite(ttl) || ttl <= 0)
      throw new AiraloException("Invalid access token expiry");
    return {
      token,
      expiresAt: start + ttl * 1000,
      refreshAt:
        start +
        (ttl -
          Math.min(
            this.config.get("tokenRefreshSeconds", TOKEN_REFRESH_SECONDS),
            ttl / 10,
          )) *
          1000,
    };
  }
}

module.exports = OAuthService;
