const deadline = require("../core/Deadline");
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
function interrupted(error) {
  return (
    error === "MAINTENANCE_DISPATCH_STOPPED" ||
    error?.code === "MAINTENANCE_DISPATCH_STOPPED" ||
    error?.message === "MAINTENANCE_DISPATCH_STOPPED" ||
    error?.name === "AbortError" ||
    error?.code === "ABORT_ERR" ||
    error?.code === "ERR_CANCELED"
  );
}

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

  cooldownUntil() {
    const { entry, failure } = this.session();
    return Math.max(entry?.retryAt ?? 0, failure?.retryAt ?? 0);
  }

  cooldownInfo() {
    const { entry, failure, lastAuthError } = this.session();
    const entryRetry = entry?.retryAt ?? 0;
    const failureRetry = failure?.retryAt ?? 0;
    const retryAt = Math.max(entryRetry, failureRetry);
    if (retryAt <= Date.now()) return null;
    if (failure && failureRetry >= entryRetry) {
      return {
        retryAt,
        requestCode: failure.code,
        statusCode: failure.statusCode,
      };
    }
    if (lastAuthError && lastAuthError.retryAt >= entryRetry) {
      return {
        retryAt,
        requestCode: lastAuthError.code,
        statusCode: lastAuthError.statusCode,
      };
    }
    return { retryAt, requestCode: "AUTH_COOLDOWN" };
  }

  current(token) {
    const { entry } = this.session();
    return entry?.token === token && this.usable(entry);
  }

  async getAccessToken() {
    try {
      const token = await this.acquire();
      this.config.get("authSignal")?.throwIfAborted();
      return token;
    } catch (error) {
      if (
        !this.config.get("authSignal")?.aborted &&
        !interrupted(error) &&
        Object.isExtensible(error)
      ) {
        error.phase = "authentication";
        error.businessRequestDispatched = false;
      }
      throw error;
    }
  }

  async acquire() {
    this.config.get("authSignal")?.throwIfAborted();
    const state = this.session();
    if (state.pending) return state.pending;
    if (state.failure?.retryAt > Date.now()) {
      if (state.allowFallback && this.usable(state.entry))
        return state.entry.token;
      throw state.failure;
    }
    const interval = this.config.get("tokenCacheRecheckSeconds", 30) * 1000;
    if (
      (!this.adapter ||
        (interval > 0 && state.checkedAt + interval > Date.now())) &&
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

  async access(work, parent = this.config.get("authSignal")) {
    const scope = deadline(
      parent,
      this.config.get("tokenCacheTimeoutMs", 130000),
    );
    try {
      const result = await scope.run(work);
      scope.signal.throwIfAborted();
      return validateRecord(result);
    } catch (cause) {
      // An adapter can lose its lock while its callback is still in fetch.
      const timedOut = scope.signal.aborted;
      scope.cancel();
      parent?.throwIfAborted();
      if (!timedOut && interrupted(cause)) throw cause;
      const error = Object.assign(
        new AiraloException("Token cache unavailable"),
        { code: "AUTH_CACHE", retryAt: Date.now() + 60000 },
      );
      const state = this.session();
      state.failure = error;
      state.allowFallback = false;
      throw error;
    } finally {
      scope.close();
    }
  }

  async resolveToken(state) {
    const { adapter, key } = this;
    let failure;
    const refresh = async (entry, signal) => {
      signal?.throwIfAborted();
      if (
        entry?.retryAt > Date.now() ||
        (this.usable(entry) && entry.refreshAt > Date.now())
      )
        return entry;
      try {
        const next = await this.authenticate(signal);
        signal?.throwIfAborted();
        if (!this.usable(next))
          throw new AiraloException("Expired or rejected access token");
        return next;
      } catch (error) {
        signal?.throwIfAborted();
        if (interrupted(error)) throw error;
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
      const checkedAt = Date.now();
      try {
        entry = await this.access((signal) => adapter.read(key, signal));
      } catch (error) {
        // A failed read provides no new state. Never substitute local state
        // after a successful miss, a failed transaction or a rejected token.
        if (error !== state.failure || !this.usable(state.entry)) throw error;
        state.allowFallback = true;
        return state.entry.token;
      }
      state.checkedAt = undefined;
      state.entry = entry;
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
      state.checkedAt = checkedAt;
    } else entry = await refresh(entry, this.config.get("authSignal"));
    state.entry = entry;
    if (failure) {
      state.lastAuthError = {
        code: failure.code,
        statusCode: failure.statusCode,
        retryAt: failure.retryAt,
      };
    } else if (!entry?.retryAt || entry.retryAt <= Date.now()) {
      delete state.lastAuthError;
    }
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
    if (state.entry?.token === token) {
      state.checkedAt = undefined;
      delete state.failure;
      state.allowFallback = false;
    }
    state.entry = remove(state.entry);
    this.scheduleCleanup(state);
    if (this.adapter)
      await this.access(
        (signal) =>
          this.adapter.update(
            this.key,
            async (entry) => remove(validateRecord(entry)),
            signal,
          ),
        null,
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
