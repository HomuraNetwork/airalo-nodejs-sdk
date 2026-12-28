const UsageError = require("../exceptions/UsageError");
const Cached = require("../helpers/Cached");
const { createHash } = require("node:crypto");
const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");
const {
  USAGE_CACHE_SECONDS,
  USAGE_PER_SECOND,
  REFUND_REASONS,
  REFUND_ICCID_LIMIT,
  REFUND_NOTES_LIMIT,
} = require("../constants/SdkConstants");

// Expose only V2 single-card fields, including zero counters on unlimited plans.
function usageData(id, data) {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    data.error ||
    data.errors ||
    data.success === false ||
    [data.iccid, data.sim_iccid].some((value) => value != null && value !== id)
  )
    return null;
  const result = {};
  for (const key of [
    "remaining",
    "total",
    "remaining_voice",
    "remaining_text",
    "total_voice",
    "total_text",
  ]) {
    if (Number.isFinite(data[key])) result[key] = data[key];
  }
  if (typeof data.status === "string" && data.status.trim())
    result.status = data.status;
  if (!Object.keys(result).length) return null;
  if (typeof data.expired_at === "string" || data.expired_at === null)
    result.expired_at = data.expired_at;
  if (typeof data.is_unlimited === "boolean" || data.is_unlimited === null)
    result.is_unlimited = data.is_unlimited;
  for (const field of ["updated_at", "last_updated_at", "timestamp"]) {
    if (typeof data[field] === "string" || Number.isFinite(data[field]))
      result[field] = data[field];
  }
  return result;
}

class SimService {
  async getSims({ page = 1, limit, iccid, createdAt, include } = {}) {
    if (
      ![page, limit ?? 1].every((n) => Number.isSafeInteger(n) && n > 0) ||
      (iccid !== undefined &&
        (typeof iccid !== "string" || !/^\d{1,22}$/.test(iccid))) ||
      (createdAt !== undefined &&
        !/^\d{4}-\d{2}-\d{2} - \d{4}-\d{2}-\d{2}$/.test(createdAt)) ||
      (include !== undefined &&
        (typeof include !== "string" ||
          !include
            .split(",")
            .every((key) =>
              ["order", "order.status", "order.user"].includes(key),
            )))
    )
      throw new AiraloException("Invalid eSIM search");
    const result = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(this.baseUrl + API_CONSTANTS.ENDPOINTS.SIMS, {
        page,
        ...(limit && { limit }),
        ...(iccid && { "filter[iccid]": iccid }),
        ...(createdAt && { "filter[created_at]": createdAt }),
        ...(include && { include }),
      });
    if (
      !Array.isArray(result?.data) ||
      !Number.isSafeInteger(result.meta?.last_page)
    )
      throw new AiraloException("Invalid eSIM page");
    return result;
  }

  async updateSimBrand(iccid, brand) {
    if (
      !this.isIccid(iccid) ||
      (brand !== null && (typeof brand !== "string" || !brand.trim()))
    )
      throw new AiraloException("Invalid eSIM brand request");
    const form = new FormData();
    form.set("brand_settings_name", brand ?? "");
    const result = await this.sendForm(
      API_CONSTANTS.ENDPOINTS.SIMS +
        "/" +
        iccid +
        "/" +
        API_CONSTANTS.ENDPOINTS.SIMS_BRAND,
      "PUT",
      form,
      200,
    );
    if (result?.data?.brand_settings_name !== brand)
      throw new AiraloException("Unexpected eSIM brand");
    return result;
  }

  async getSim(iccid) {
    if (!this.isIccid(iccid)) throw new AiraloException("Invalid ICCID");
    const result = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(this.baseUrl + API_CONSTANTS.ENDPOINTS.SIMS + "/" + iccid);
    if (result?.data?.iccid !== iccid)
      throw new AiraloException("Unexpected eSIM");
    return result.data;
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

  async sendForm(path, method, form, expectedStatus) {
    // Use the same multipart boundary for the header and the bytes sent by HttpClient.
    const encoded = new Response(form);
    const body = Buffer.from(await encoded.arrayBuffer());
    return this.httpClient
      .setHeaders([
        "Accept: application/json",
        `Authorization: Bearer ${this.accessToken}`,
        `Content-Type: ${encoded.headers.get("content-type")}`,
      ])
      .request(this.baseUrl + path, {
        method,
        body,
        expectedStatus,
      });
  }

  async requestRefund({ iccids, reason, notes, email } = {}) {
    if (
      !Array.isArray(iccids) ||
      !iccids.length ||
      iccids.length > REFUND_ICCID_LIMIT ||
      iccids.some((id) => typeof id !== "string" || !id.trim())
    ) {
      throw new AiraloException(
        `Provide 1 to ${REFUND_ICCID_LIMIT} ICCIDs as strings.`,
      );
    }
    if (!REFUND_REASONS.includes(reason)) {
      throw new AiraloException("A refund reason is required.");
    }
    if (
      notes !== undefined &&
      (typeof notes !== "string" || [...notes].length > REFUND_NOTES_LIMIT)
    ) {
      throw new AiraloException(
        `Refund notes must be a string of at most ${REFUND_NOTES_LIMIT} characters.`,
      );
    }
    if (reason === "OTHERS" && !notes?.trim()) {
      throw new AiraloException("Refund notes are required for OTHERS.");
    }

    const form = new FormData();
    form.set("iccids", JSON.stringify(iccids));
    form.set("reason", JSON.stringify(reason));
    if (notes) form.set("notes", notes);
    if (email) form.set("email", email);

    const result = await this.sendForm(
      API_CONSTANTS.ENDPOINTS.REFUND,
      "POST",
      form,
      202,
    );
    if (
      typeof result?.data?.refund_id !== "string" ||
      !result.data.refund_id.trim()
    )
      throw new AiraloException("Missing refund ID");
    return result;
  }

  /**
   * @param {Object} params - Optional parameters for the request
   * @returns {Promise<Object|null>} SIM usage data or null
   */
  async simUsage(params = {}, options = undefined) {
    const url = this.buildUrl(params);
    const load = async (signal) => {
      const client = this.httpClient.setHeaders([
        `Authorization: Bearer ${this.accessToken}`,
      ]);
      const response = await (options
        ? client.get(url, {}, signal, options.batch)
        : client.get(url));
      const data = response?.data;
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data) ||
        response.error ||
        response.errors ||
        response.success === false ||
        data.error ||
        data.errors ||
        (data.iccid != null && data.iccid !== params.iccid) ||
        (data.sim_iccid != null && data.sim_iccid !== params.iccid) ||
        (!data.usage && !usageData(params.iccid, data))
      )
        return null;
      return response;
    };
    const key = this.getKey(url, params);
    return options
      ? Cached.get(load, key, USAGE_CACHE_SECONDS, options)
      : Cached.get(load, key, USAGE_CACHE_SECONDS);
  }

  async usageEntries(iccids, options) {
    if (!Array.isArray(iccids) || (!options && iccids.length === 0)) {
      throw new AiraloException(
        'The parameter "iccids" must be an array of ICCID numbers.',
      );
    }
    const unique = [...new Set(iccids)];
    if (unique.some((id) => !this.isIccid(id)))
      throw new AiraloException('The parameter "iccid" is invalid.');
    const { concurrency = USAGE_PER_SECOND, signal, batch } = options ?? {};
    const entries = new Array(unique.length);
    const queue = unique.entries();
    let stopped = false;
    const worker = async () => {
      for (const [index, id] of queue) {
        if (stopped || batch?.retryAt) return;
        signal?.throwIfAborted();
        try {
          const response = await this.simUsage({ iccid: id }, options);
          entries[index] = { id, data: response?.data ?? null };
        } catch (error) {
          if (
            options &&
            (signal?.aborted ||
              error?.name === "AbortError" ||
              error?.code === "MAINTENANCE_DISPATCH_STOPPED" ||
              error?.message === "MAINTENANCE_DISPATCH_STOPPED" ||
              error === "MAINTENANCE_DISPATCH_STOPPED")
          ) {
            stopped = true;
            throw error;
          }
          const auth = error?.phase === "authentication";
          if (
            batch &&
            (auth ||
              error?.statusCode === 429 ||
              error?.code === "USAGE_DEFERRED" ||
              (Number.isFinite(error?.retryAt) && error.statusCode >= 400))
          ) {
            batch.retryAt = Math.max(
              batch.retryAt,
              error.retryAt || Date.now() + 60000,
            );
            if (auth || error?.code === "RATE_LIMIT") {
              batch.requestCode ||= error.code;
              if (
                Number.isInteger(error.statusCode) &&
                !Number.isInteger(batch.statusCode)
              )
                batch.statusCode = error.statusCode;
            } else if (error?.code === "USAGE_DEFERRED" && error.requestCode) {
              batch.requestCode ||= error.requestCode;
              if (
                Number.isInteger(error.statusCode) &&
                !Number.isInteger(batch.statusCode)
              )
                batch.statusCode = error.statusCode;
            }
            // OAuth and local dispatch guards failed before any usage GET.
            if (
              auth ||
              error.code === "RATE_LIMIT" ||
              error.code === "USAGE_DEFERRED"
            )
              return;
          }
          entries[index] = { id, error };
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, unique.length) }, worker),
    );
    signal?.throwIfAborted();
    if (batch?.retryAt) {
      for (const [index, id] of unique.entries()) {
        entries[index] ??= {
          id,
          error: {
            code: "USAGE_DEFERRED",
            retryAt: batch.retryAt,
            ...(batch.requestCode ? { requestCode: batch.requestCode } : {}),
            ...(Number.isInteger(batch.statusCode)
              ? { statusCode: batch.statusCode }
              : {}),
          },
        };
      }
    }
    return entries;
  }

  async simUsageBulk(iccids = []) {
    const entries = await this.usageEntries(iccids);
    return Object.fromEntries(
      entries.map((entry) => [
        entry.id,
        "error" in entry ? entry.error : entry.data,
      ]),
    );
  }

  async getUsageBulk(iccids, options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options))
      throw new AiraloException("Invalid usage options");
    const {
      concurrency = USAGE_PER_SECOND,
      signal,
      bypassCache = false,
    } = options;
    if (
      !Number.isSafeInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > USAGE_PER_SECOND ||
      typeof bypassCache !== "boolean" ||
      (signal !== undefined && !(signal instanceof AbortSignal))
    )
      throw new AiraloException("Invalid usage options");
    const entries = await this.usageEntries(iccids, {
      concurrency,
      signal,
      bypassCache,
      batch: { retryAt: 0 },
    });
    const results = entries.map(({ id, data, error }) => {
      const usage = usageData(id, data);
      return usage
        ? { id, ok: true, data: usage }
        : { id, ok: false, error: new UsageError(error) };
    });
    return { results };
  }

  /**
   * @param {Object} params - Optional parameters for the request
   * @returns {Promise<Object|null>} SIM topup data
   */
  async simTopups(params = {}) {
    const url = this.buildUrl(params, API_CONSTANTS.ENDPOINTS.SIMS_TOPUPS);

    return Cached.get(
      async () => {
        const response = await this.httpClient
          .setHeaders([`Authorization: Bearer ${this.accessToken}`])
          .get(url);

        return response?.data ? response : null;
      },
      this.getKey(url, params),
      300,
    );
  }

  /**
   * @param {Object} params - Optional parameters for the request
   * @returns {Promise<Object|null>} SIM package history data
   */
  async simPackageHistory(params = {}) {
    const url = this.buildUrl(params, API_CONSTANTS.ENDPOINTS.SIMS_PACKAGES);

    return Cached.get(
      async () => {
        const response = await this.httpClient
          .setHeaders([`Authorization: Bearer ${this.accessToken}`])
          .get(url);

        return response?.data ? response : null;
      },
      this.getKey(url, params),
      900,
    );
  }

  /**
   * @param {Object} params - Request parameters
   * @param {string} [slug] - Optional URL slug
   * @returns {string} Constructed URL
   */
  buildUrl(params, slug = null) {
    if (!params.iccid || !this.isIccid(params.iccid)) {
      throw new AiraloException('The parameter "iccid" is invalid.');
    }

    const iccid = String(params.iccid);
    return `${this.baseUrl}${API_CONSTANTS.ENDPOINTS.SIMS}/${iccid}/${slug || API_CONSTANTS.ENDPOINTS.SIMS_USAGE}`;
  }

  /**
   * @param {string} url
   * @param {Object} params
   * @returns {string}
   */
  getKey(url, params) {
    return createHash("sha256")
      .update(
        JSON.stringify([
          this.config.getCredentials?.(),
          url,
          params,
          this.config.getHttpHeaders(),
        ]),
      )
      .digest("hex");
  }

  /**
   * @param {*} val
   * @returns {boolean}
   */
  isIccid(val) {
    return (
      typeof val === "string" &&
      /^\d+$/.test(val) &&
      val.length >= 16 &&
      val.length <= 22
    );
  }
}

module.exports = SimService;
