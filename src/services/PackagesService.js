const Cached = require("../helpers/Cached");
const { createHash } = require("node:crypto");
const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");

class PackagesService {
  async getProductInformation(slug) {
    if (typeof slug !== "string" || !/^[a-zA-Z0-9_-]+$/.test(slug))
      throw new AiraloException("Invalid package slug");
    const result = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(
        this.baseUrl +
          API_CONSTANTS.ENDPOINTS.PACKAGES +
          "/" +
          slug +
          "/" +
          API_CONSTANTS.ENDPOINTS.PRODUCT_INFORMATION,
      );
    const info = result?.data;
    if (
      info?.package_id !== slug ||
      typeof info.version_hash !== "string" ||
      !info.version_hash ||
      typeof info.is_fair_usage_policy !== "boolean" ||
      [
        info.fair_usage_policy,
        info.throttled_download_speed_mbit,
        info.throttled_upload_speed_mbit,
        info.pib_version_pdf_link,
      ].some((value) => value != null && typeof value !== "string") ||
      [info.throttle_threshold_mb, info.pib_version].some(
        (value) =>
          value != null &&
          (!Number.isInteger(value) || value < 0 || value > 2147483647),
      )
    )
      throw new AiraloException("Invalid product information");
    return result.data;
  }

  constructor(config, httpClient, accessToken) {
    if (!accessToken) {
      throw new AiraloException(
        "Invalid access token please check your credentials",
      );
    }

    this.accessToken = accessToken;
    this.config = config;
    this.baseUrl = this.config.getUrl();
    this.httpClient = httpClient;
  }

  async getPackagePages({
    page = null,
    pageSize = 1000,
    concurrency = 4,
    maxPages = null,
  } = {}) {
    for (const value of [page ?? 1, pageSize, concurrency, maxPages ?? 1]) {
      if (!Number.isSafeInteger(value) || value < 1)
        throw new AiraloException(
          "Expected positive integer pagination options",
        );
    }
    const url = this.buildUrl({ limit: pageSize });
    const fetchPage = async (number) => {
      const result = await this.httpClient
        .setHeaders([`Authorization: Bearer ${this.accessToken}`])
        .get(url, { page: number });
      if (
        !Array.isArray(result?.data) ||
        (result.meta?.current_page != null &&
          Number(result.meta.current_page) !== number) ||
        (number > 1 && !page && !result.data.length)
      )
        throw new AiraloException("Invalid package page");
      return result;
    };
    const first = await fetchPage(page ?? 1);
    const pagesAvailable = Number(first.meta?.last_page);
    if (
      !Number.isSafeInteger(pagesAvailable) ||
      pagesAvailable < 1 ||
      (!page && pagesAvailable > 1 && !first.data.length)
    )
      throw new AiraloException("Invalid package pagination");
    const pagesFetched = page
      ? 1
      : Math.min(maxPages ?? pagesAvailable, pagesAvailable);
    const data = [...first.data];
    let { pricing } = first;
    for (let start = 2; start <= pagesFetched; start += concurrency) {
      const count = Math.min(concurrency, pagesFetched - start + 1);
      const batch = await Promise.allSettled(
        Array.from({ length: count }, (_, i) => fetchPage(start + i)),
      );
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason;
        data.push(...result.value.data);
        pricing ??= result.value.pricing;
      }
    }
    return {
      data,
      pricing,
      meta: first.meta,
      parallel: concurrency > 1,
      pageSize,
      pageConcurrency: concurrency,
      pagesFetched,
      pagesAvailable,
      pagesCapped: !page && pagesFetched < pagesAvailable,
    };
  }

  async getPackages(params = {}) {
    for (const value of [params.page, params.limit]) {
      if (value != null && (!Number.isSafeInteger(value) || value < 1))
        throw new AiraloException(
          "Expected positive integer pagination options",
        );
    }
    const url = this.buildUrl(params);

    try {
      const result = await Cached.get(
        async () => {
          let currentPage = params.page ?? 1;
          const result = { data: [] };

          while (true) {
            const pageUrl = currentPage ? `${url}&page=${currentPage}` : url;

            const response = await this.httpClient
              .setHeaders([`Authorization: Bearer ${this.accessToken}`])
              .get(pageUrl);

            const last = Number(response?.meta?.last_page ?? currentPage);
            if (
              !Array.isArray(response?.data) ||
              !Number.isSafeInteger(last) ||
              last < 1 ||
              (!response.data.length && currentPage > (params.page ?? 1))
            )
              throw new AiraloException("Invalid package page");
            if (response.data.length === 0) {
              break;
            }

            if (response && response.pricing) {
              result.pricing = response.pricing;
            }

            result.data = [...result.data, ...response.data];

            if (params.limit && result.data.length >= params.limit) {
              result.data = result.data.slice(0, params.limit);
              break;
            }

            if (currentPage >= last) {
              break;
            }

            currentPage++;
          }

          return params.flat ? this.flatten(result) : result;
        },
        this.getKey(url, params),
      );

      return result?.data?.length ? result : null;
    } catch (error) {
      if (error.statusCode || error.code) throw error;
      throw new AiraloException(`Failed to fetch packages: ${error.message}`);
    }
  }

  buildUrl(params = {}) {
    const url = `${this.baseUrl}${API_CONSTANTS.ENDPOINTS.PACKAGES}?`;
    const queryParams = {};

    queryParams.include = "topup";

    if (params.simOnly === true) {
      delete queryParams.include;
    }

    if (params.type === "local") {
      queryParams["filter[type]"] = "local";
    }

    if (params.type === "global") {
      queryParams["filter[type]"] = "global";
    }

    if (params.country) {
      queryParams["filter[country]"] = params.country;
    }

    if (params.limit && params.limit > 0) {
      queryParams.limit = params.limit;
    }

    const queryString = Object.entries(queryParams)
      .map(
        ([key, value]) =>
          `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
      )
      .join("&");

    return url + queryString;
  }

  flatten(data) {
    const flattened = { data: [] };
    flattened.pricing = data?.pricing ?? {};

    for (const each of data.data) {
      for (const operator of each.operators) {
        for (const pkg of operator.packages) {
          const countries = (
            operator.countries ?? (each.country_code ? [each] : [])
          ).map((country) => country.country_code);

          flattened.data.push({
            ...pkg,
            package_id: pkg.id,
            slug: each.slug,
            type: pkg.type,
            price: pkg.price,
            net_price: pkg?.net_price ?? null,
            amount: pkg.amount,
            day: pkg.day,
            is_unlimited: pkg.is_unlimited,
            title: pkg.title,
            is_fair_usage_policy: pkg.is_fair_usage_policy ?? false,
            fair_usage_policy: pkg.fair_usage_policy ?? null,
            data: pkg.data,
            short_info: pkg.short_info,
            voice: pkg.voice,
            text: pkg.text,
            plan_type: operator.plan_type,
            activation_policy: operator.activation_policy,
            operator: {
              title: operator.title,
              is_roaming: operator.is_roaming,
              info: operator.info,
            },
            countries,
            image: operator.image?.url || null,
            other_info: operator.other_info,
          });
        }
      }
    }

    return flattened;
  }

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
}

module.exports = PackagesService;
