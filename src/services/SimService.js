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
  async simUsage(params = {}) {
    const url = this.buildUrl(params);

    return Cached.get(
      async () => {
        const response = await this.httpClient
          .setHeaders([`Authorization: Bearer ${this.accessToken}`])
          .get(url);

        return response?.data ? response : null;
      },
      this.getKey(url, params),
      USAGE_CACHE_SECONDS,
    );
  }

  /**
   * @param {string[]} iccids - Array of ICCID numbers
   * @returns {Promise<Object|null>} Bulk SIM usage data
   */
  async simUsageBulk(iccids = []) {
    if (!Array.isArray(iccids) || iccids.length === 0) {
      throw new AiraloException(
        'The parameter "iccids" must be an array of ICCID numbers.',
      );
    }

    const unique = [...new Set(iccids)];
    if (unique.some((id) => !this.isIccid(id)))
      throw new AiraloException('The parameter "iccid" is invalid.');
    const entries = [];
    const queue = unique.values();
    const worker = async () => {
      for (const iccid of queue) {
        try {
          const response = await this.simUsage({ iccid });
          entries.push([iccid, response?.data ?? null]);
        } catch (error) {
          entries.push([iccid, error]);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(USAGE_PER_SECOND, unique.length) }, worker),
    );
    return Object.fromEntries(entries);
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
