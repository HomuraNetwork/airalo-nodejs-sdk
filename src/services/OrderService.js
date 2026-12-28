const AiraloException = require("../exceptions/AiraloException");
const CloudSimShareValidator = require("../helpers/CloudSimShareValidator");
const API_CONSTANTS = require("../constants/ApiConstants");
const SDK_CONSTANTS = require("../constants/SdkConstants");

class OrderService {
  async getOrders({
    description,
    iccid,
    page = 1,
    code,
    status,
    createdAt,
    limit,
  } = {}) {
    if (
      [code, description].some(
        (value) =>
          value !== undefined && (typeof value !== "string" || !value.trim()),
      ) ||
      (status !== undefined &&
        !["completed", "failed", "partially_refunded", "refunded"].includes(
          status,
        )) ||
      (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) ||
      (createdAt !== undefined &&
        !/^\d{4}-\d{2}-\d{2} - \d{4}-\d{2}-\d{2}$/.test(createdAt)) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      (iccid !== undefined && !/^\d{15,22}$/.test(iccid))
    )
      throw new AiraloException("Invalid order search");
    const result = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(this.config.getUrl() + API_CONSTANTS.ENDPOINTS.ORDERS_SLUG, {
        include: "sims,status",
        ...(description && { "filter[description]": description }),
        ...(code && { "filter[code]": code }),
        ...(status && { "filter[order_status]": status }),
        ...(createdAt && { "filter[created_at]": createdAt }),
        ...(limit && { limit }),
        ...(iccid ? { "filter[iccid]": iccid } : {}),
        page,
      });
    if (
      !Array.isArray(result?.data) ||
      !Number.isSafeInteger(result.meta?.last_page)
    )
      throw new AiraloException("Invalid orders page");
    return result;
  }

  constructor(config, httpClient, signature, accessToken) {
    if (!accessToken) {
      throw new AiraloException(
        "Invalid access token please check your credentials",
      );
    }

    this.config = config;
    this.httpClient = httpClient;
    this.signature = signature;
    this.accessToken = accessToken;
  }

  async getOrder(id) {
    if (
      !(Number.isSafeInteger(id) && id > 0) &&
      !(typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id))
    ) {
      throw new AiraloException("Invalid order ID");
    }
    return this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(
        `${this.config.getUrl()}${API_CONSTANTS.ENDPOINTS.ORDERS_SLUG}/${id}`,
        { include: "sims" },
      );
  }

  async createOrder(payload) {
    this.validateOrder(payload);

    const response = await this.httpClient
      .setHeaders(this.getHeaders(payload))
      .post(
        `${this.config.getUrl()}${API_CONSTANTS.ENDPOINTS.ORDERS_SLUG}`,
        payload,
      );

    return response;
  }

  async createOrderWithEmailSimShare(payload, esimCloud) {
    this.validateOrder(payload);
    this.validateCloudSimShare(esimCloud);

    const orderPayload = {
      ...payload,
      to_email: esimCloud.to_email,
      sharing_option: esimCloud.sharing_option,
    };

    if (esimCloud.copy_address) {
      orderPayload.copy_address = esimCloud.copy_address;
    }

    const response = await this.httpClient
      .setHeaders(this.getHeaders(orderPayload))
      .post(
        `${this.config.getUrl()}${API_CONSTANTS.ENDPOINTS.ORDERS_SLUG}`,
        orderPayload,
      );

    return response;
  }

  async createOrderAsync(payload) {
    this.validateOrder(payload);

    const response = await this.httpClient
      .setHeaders(this.getHeaders(payload))
      .post(
        `${this.config.getUrl()}${API_CONSTANTS.ENDPOINTS.ASYNC_ORDERS_SLUG}`,
        payload,
      );

    return response;
  }

  async createOrderBulk(packages, description = null) {
    return this.submitBulk(packages, description, (payload) =>
      this.createOrder(payload),
    );
  }

  async createOrderBulkWithEmailSimShare(
    packages,
    esimCloud,
    description = null,
  ) {
    this.validateCloudSimShare(esimCloud);
    return this.submitBulk(packages, description, (payload) =>
      this.createOrderWithEmailSimShare(payload, esimCloud),
    );
  }

  async createOrderAsyncBulk(packages, webhookUrl = null, description = null) {
    return this.submitBulk(packages, description, (payload) =>
      this.createOrderAsync({ ...payload, webhook_url: webhookUrl }),
    );
  }

  async submitBulk(packages, description, send) {
    this.validateBulkOrder(packages);
    // Validate the entire batch before making any irreversible request.
    const payloads = Object.entries(packages).map(([package_id, quantity]) => {
      const payload = {
        package_id,
        quantity,
        type: "sim",
        description: description ?? "Bulk order placed via Airalo Node.js SDK",
      };
      this.validateOrder(payload);
      return payload;
    });
    const results = await Promise.all(
      payloads.map(async (payload) => {
        try {
          return [payload.package_id, await send(payload)];
        } catch (error) {
          const {
            message,
            statusCode,
            providerCode,
            code,
            requiresOrderLookup,
          } = error;
          return [
            payload.package_id,
            {
              data: {
                error: message,
                statusCode,
                providerCode,
                code,
                requiresOrderLookup,
              },
              meta: { message: "error" },
            },
          ];
        }
      }),
    );
    return Object.fromEntries(results);
  }

  getHeaders(payload) {
    return [
      "Content-Type: application/json",
      `Authorization: Bearer ${this.accessToken}`,
      `airalo-signature: ${this.signature.getSignature(payload)}`,
    ];
  }

  validateOrder(payload) {
    if (typeof payload.package_id !== "string" || !payload.package_id.trim()) {
      throw new AiraloException("The package_id is required");
    }

    if (!Number.isSafeInteger(payload.quantity) || payload.quantity < 1) {
      throw new AiraloException("The quantity is required");
    }

    if (payload.quantity > SDK_CONSTANTS.ORDER_LIMIT) {
      throw new AiraloException(
        `The quantity may not be greater than ${SDK_CONSTANTS.BULK_ORDER_LIMIT}`,
      );
    }
  }

  validateCloudSimShare(simCloudShare) {
    CloudSimShareValidator.validate(simCloudShare, [
      "to_email",
      "sharing_option",
    ]);
  }

  validateBulkOrder(payload) {
    if (Object.keys(payload).length > SDK_CONSTANTS.BULK_ORDER_LIMIT) {
      throw new AiraloException(
        `The packages count may not be greater than ${SDK_CONSTANTS.BULK_ORDER_LIMIT}`,
      );
    }
  }
}

module.exports = OrderService;
