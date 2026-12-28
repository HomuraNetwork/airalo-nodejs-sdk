const { ENDPOINTS } = require("../constants/ApiConstants");
const waitForCapacity = require("./RateLimit");
const querystring = require("querystring");
const AiraloException = require("../exceptions/AiraloException");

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

  async request(url, { method, body, headers = {}, expectedStatus } = {}) {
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
    if (url.startsWith(base))
      await waitForCapacity(client_id, url.slice(base.length).split("?")[0]);
    let token;
    if (
      requestHeaders.Authorization &&
      this.oauth &&
      url.startsWith(base) &&
      url !== base + ENDPOINTS.TOKEN
    ) {
      token = await this.oauth.getAccessToken();
      requestHeaders.Authorization = "Bearer " + token;
    }
    if (checkReady) await checkReady();
    beforeRequest?.();
    const signal = AbortSignal.timeout(this.timeout);
    let response, payload;
    try {
      response = await fetch(url, {
        method,
        body,
        headers: { ...requestHeaders, ...headers },
        redirect: "error",
        signal,
      });
      if (token && response.status === 401) this.oauth.invalidate(token);
      if (method !== "HEAD" && response.status !== 204)
        payload = await response.json();
    } catch (error) {
      if (signal.aborted)
        throw Object.assign(new AiraloException("Request timed out"), {
          code: "ETIMEDOUT",
        });
      if (!response) throw error;
      throw Object.assign(new AiraloException("Invalid Airalo response"), {
        statusCode: response.status,
        providerCode: "invalid_response",
      });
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
        providerCode,
        ...(response.status === 422 && providerCode === "83"
          ? { requiresOrderLookup: true }
          : {}),
      });
    }
    return payload;
  }

  async get(url, params = {}) {
    if (Object.keys(params).length)
      url += (url.includes("?") ? "&" : "?") + querystring.stringify(params);
    return this.request(url, { method: "GET" });
  }

  async post(url, params = {}) {
    const body = typeof params === "object" ? JSON.stringify(params) : params;

    return this.request(url, {
      method: "POST",
      body,
    });
  }

  async head(url) {
    return this.request(url, { method: "HEAD" });
  }
}

module.exports = HttpClient;
