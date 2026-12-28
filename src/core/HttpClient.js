const deadline = require("./Deadline");
const { TOKEN_TIMEOUT_SECONDS } = require("../constants/SdkConstants");
const { ENDPOINTS } = require("../constants/ApiConstants");
const waitForCapacity = require("./RateLimit");
const querystring = require("querystring");
const AiraloException = require("../exceptions/AiraloException");

const cooldowns = new Map();
function backoff(key, until) {
  if ((cooldowns.get(key) || 0) >= until) return;
  cooldowns.set(key, until);
  const cleanup = () => {
    if (cooldowns.get(key) !== until) return;
    if (Date.now() >= until) cooldowns.delete(key);
    else setTimeout(cleanup, Math.min(2147483647, until - Date.now())).unref();
  };
  cleanup();
}

class HttpClient {
  constructor(config) {
    this.config = config;
    this.defaultHeaders = this.config.getHttpHeaders();
    this.requestHeaders = [...this.defaultHeaders];
    this.setTimeout(config.get("timeoutSeconds", 60));
  }

  setHeaders(headers = []) {
    this.requestHeaders = [...this.defaultHeaders, ...headers];
    return this;
  }

  setTimeout(timeout = 30) {
    this.timeout = timeout * 1000;
    return this;
  }

  async request(
    url,
    {
      method,
      body,
      headers = {},
      authSignal,
      requestSignal,
      usageBatch,
      expectedStatus,
    } = {},
  ) {
    // Snapshot before awaiting. Refreshing may itself use this client.
    const fields = new Map();
    for (const header of this.requestHeaders) {
      const i = header.indexOf(":");
      const key = header.slice(0, i).trim();
      fields.set(key.toLowerCase(), [key, header.slice(i + 1).trim()]);
    }
    const requestHeaders = Object.fromEntries(fields.values());
    const { checkReady, beforeRequest, client_id } = this.config.getConfig();
    const base = this.config.getUrl();

    const path = url.startsWith(base)
      ? url.slice(base.length).split("?")[0]
      : "";
    const bucket = JSON.stringify([base, client_id, path]);
    const isUsage =
      path.startsWith(ENDPOINTS.SIMS + "/") &&
      path.endsWith("/" + ENDPOINTS.SIMS_USAGE);
    const usageBucket = JSON.stringify([base, client_id, "bulk-usage"]);
    const needsToken =
      requestHeaders.Authorization &&
      this.oauth &&
      path &&
      path !== ENDPOINTS.TOKEN;
    let token, signal, response, payload, io;
    const ready = async () => {
      requestSignal?.throwIfAborted();
      authSignal?.throwIfAborted();
      if (checkReady) await checkReady();
    };
    const guard = () => {
      requestSignal?.throwIfAborted();
      authSignal?.throwIfAborted();
      beforeRequest?.();
      if (usageBatch) {
        const usageUntil = cooldowns.get(usageBucket) ?? 0;
        const authCooldown = this.oauth?.cooldownInfo?.();
        const authUntil =
          authCooldown?.retryAt ?? this.oauth?.cooldownUntil?.() ?? 0;
        const until = Math.max(usageUntil, authUntil);
        if (until > Date.now()) {
          usageBatch.retryAt = Math.max(until, usageBatch.retryAt);
          if (
            authUntil >= usageUntil &&
            authCooldown?.requestCode &&
            !usageBatch.requestCode
          ) {
            usageBatch.requestCode = authCooldown.requestCode;
            if (Number.isInteger(authCooldown.statusCode))
              usageBatch.statusCode = authCooldown.statusCode;
          }
        }
        if (usageBatch.retryAt)
          throw Object.assign(new AiraloException("Usage deferred"), {
            code: "USAGE_DEFERRED",
            retryAt: usageBatch.retryAt,
            ...(usageBatch.requestCode
              ? { requestCode: usageBatch.requestCode }
              : {}),
            ...(Number.isInteger(usageBatch.statusCode)
              ? { statusCode: usageBatch.statusCode }
              : {}),
          });
      }
      const until = cooldowns.get(bucket);
      if (until > Date.now())
        throw Object.assign(new AiraloException("Rate limited"), {
          statusCode: 429,
          retryAt: until,
          code: "RATE_LIMIT",
        });
    };
    await ready();
    guard();
    const prepare = needsToken
      ? async () => {
          if (!token || this.oauth.adapter || !this.oauth.current?.(token)) {
            token = await this.oauth.getAccessToken();
            requestHeaders.Authorization = "Bearer " + token;
          }
        }
      : null;
    const dispatch = () => {
      requestSignal?.throwIfAborted();
      authSignal?.throwIfAborted();
      const send = (signal) =>
        fetch(url, {
          method,
          body,
          headers: { ...requestHeaders, ...headers },
          redirect: "error",
          signal,
        });
      if (requestSignal) {
        io = deadline(requestSignal, this.timeout);
        ({ signal } = io);
        return io.run(send);
      }
      if (path === ENDPOINTS.TOKEN) {
        const timeout =
          this.config.get("tokenTimeoutSeconds", TOKEN_TIMEOUT_SECONDS) * 1000;
        io = deadline(authSignal, Math.min(timeout, this.timeout));
        ({ signal } = io);
        return io.run(send);
      }
      signal = AbortSignal.timeout(this.timeout);
      return send(signal);
    };
    let retryAt;
    try {
      response = await waitForCapacity(client_id, path, {
        prepare,
        ready,
        guard,
        dispatch,
        usage: this.config.getConfig().usagePerSecond,
        pib: this.config.get("pibPerSecond", 5),
        valid: () => !token || !this.oauth.current || this.oauth.current(token),
      });
      if (token && response.status === 401)
        try {
          await this.oauth.invalidate(token);
        } catch {
          // The rejected token stays blocked locally. Preserve the original HTTP status.
        }
      if (
        response.status === 429 ||
        ((isUsage || path === ENDPOINTS.TOKEN) &&
          !response.ok &&
          response.headers?.get?.("retry-after"))
      ) {
        const raw = response.headers?.get?.("retry-after")?.trim();
        const time =
          raw && /^\d+$/.test(raw)
            ? Date.now() + Number(raw) * 1000
            : Date.parse(raw);
        retryAt =
          Number.isFinite(time) && time > Date.now()
            ? time
            : Date.now() + 60000;
        if (
          path &&
          (response.status === 429 || usageBatch || path === ENDPOINTS.TOKEN)
        )
          backoff(bucket, retryAt);
        // Legacy reads also inform the batch guard, but keep their own per-path behavior.
        if (isUsage) backoff(usageBucket, retryAt);
        if (usageBatch) {
          usageBatch.retryAt = Math.max(usageBatch.retryAt, retryAt);
        }
      }
      if (method !== "HEAD" && response.status !== 204)
        payload = await (io ? io.run(() => response.json()) : response.json());
      if (io) signal.throwIfAborted();
    } catch (error) {
      requestSignal?.throwIfAborted();
      authSignal?.throwIfAborted();
      if (signal?.aborted && !retryAt && response?.status !== 401)
        throw Object.assign(new AiraloException("Request timed out"), {
          code: "ETIMEDOUT",
        });
      if (!response) throw error;
      throw Object.assign(new AiraloException("Invalid Airalo response"), {
        statusCode: response.status,
        ...(retryAt ? { retryAt } : {}),
        providerCode: "invalid_response",
      });
    } finally {
      io?.close();
    }
    if (
      !response.ok ||
      (expectedStatus && response.status !== expectedStatus)
    ) {
      const providerCode = String(
        payload?.meta?.code ?? payload?.code ?? payload?.data?.code ?? "",
      ).slice(0, 64);
      throw Object.assign(new AiraloException("Airalo rejected the request"), {
        statusCode: response.status,
        ...(retryAt ? { retryAt } : {}),
        providerCode,
        ...(response.status === 422 && providerCode === "83"
          ? { requiresOrderLookup: true }
          : {}),
      });
    }
    return payload;
  }

  async get(
    url,
    params = {},
    requestSignal = undefined,
    usageBatch = undefined,
  ) {
    if (Object.keys(params).length)
      url += (url.includes("?") ? "&" : "?") + querystring.stringify(params);
    return this.request(url, { method: "GET", requestSignal, usageBatch });
  }

  async post(url, params = {}, authSignal = undefined) {
    const body = typeof params === "object" ? JSON.stringify(params) : params;

    return this.request(url, {
      method: "POST",
      authSignal,
      body,
    });
  }

  async head(url) {
    return this.request(url, { method: "HEAD" });
  }
}

module.exports = HttpClient;
