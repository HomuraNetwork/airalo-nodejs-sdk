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
    const requestHeaders = Object.fromEntries(
      this.requestHeaders.map((header) => {
        const i = header.indexOf(":");
        return [header.slice(0, i), header.slice(i + 1).trim()];
      }),
    );
    const { checkReady, beforeRequest } = this.config.getConfig();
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
    if (!response.ok || (expectedStatus && response.status !== expectedStatus))
      throw Object.assign(new AiraloException("Airalo rejected the request"), {
        statusCode: response.status,
        providerCode: String(payload?.meta?.code || payload?.code || "").slice(
          0,
          64,
        ),
      });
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
