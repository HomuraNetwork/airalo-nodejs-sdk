const AiraloException = require("../exceptions/AiraloException");
const CloudSimShareValidator = require("../helpers/CloudSimShareValidator");
const API_CONSTANTS = require("../constants/ApiConstants");
const SDK_CONSTANTS = require("../constants/SdkConstants");

class FutureOrderService {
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

  async getFutureOrders({
    status = "pending",
    page = 1,
    limit,
    fromDueDate,
    toDueDate,
  } = {}) {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !["pending", "failed", "retry"].includes(status) ||
      (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) ||
      [fromDueDate, toDueDate].some(
        (value) =>
          value !== undefined && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value),
      ) ||
      (fromDueDate && toDueDate && fromDueDate > toDueDate)
    )
      throw new AiraloException("Invalid future order search");
    const result = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(this.config.getUrl() + API_CONSTANTS.ENDPOINTS.FUTURE_ORDERS, {
        status,
        page,
        ...(limit && { limit }),
        ...(fromDueDate && { from_due_date: fromDueDate }),
        ...(toDueDate && { to_due_date: toDueDate }),
      });
    if (
      !Array.isArray(result?.data) ||
      !Number.isSafeInteger(result.meta?.last_page)
    )
      throw new AiraloException("Invalid future orders");
    return result;
  }

  async createFutureOrder(payload) {
    this.validateFutureOrder(payload);
    this.validateCloudSimShare(payload);

    const response = await this.httpClient
      .setHeaders(this.getHeaders(payload))
      .post(
        `${this.config.getUrl()}${API_CONSTANTS.ENDPOINTS.FUTURE_ORDERS}`,
        payload,
      );

    return response;
  }

  async cancelFutureOrder(payload) {
    this.validateCancelFutureOrder(payload);

    const response = await this.httpClient
      .setHeaders(this.getHeaders(payload))
      .post(
        `${this.config.getUrl()}${API_CONSTANTS.ENDPOINTS.CANCEL_FUTURE_ORDERS}`,
        payload,
      );

    return response;
  }

  getHeaders(payload) {
    return [
      "Content-Type: application/json",
      `Authorization: Bearer ${this.accessToken}`,
      `airalo-signature: ${this.signature.getSignature(payload)}`,
    ];
  }

  validateFutureOrder(payload) {
    if (!payload.package_id || payload.package_id === "") {
      throw new AiraloException("The package_id is required");
    }

    if (!Number.isSafeInteger(payload.quantity) || payload.quantity < 1) {
      throw new AiraloException("The quantity is required");
    }

    if (payload.quantity > SDK_CONSTANTS.FUTURE_ORDER_LIMIT) {
      throw new AiraloException(
        `The packages count may not be greater than ${SDK_CONSTANTS.FUTURE_ORDER_LIMIT}`,
      );
    }

    if (!payload.due_date || payload.due_date === "") {
      throw new AiraloException(
        "The due_date is required (format: YYYY-MM-DD HH:mm)",
      );
    }

    // Validate date format (YYYY-MM-DD HH:mm)
    const dateRegex = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
    if (!dateRegex.test(payload.due_date)) {
      throw new AiraloException(
        "The due_date must be in the format YYYY-MM-DD HH:mm",
      );
    }
  }

  validateCloudSimShare(simCloudShare) {
    CloudSimShareValidator.validate(simCloudShare);
  }

  validateCancelFutureOrder({ request_ids: ids }) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > SDK_CONSTANTS.CANCEL_FUTURE_ORDER_LIMIT ||
      new Set(ids).size !== ids.length ||
      ids.some(
        (id) =>
          typeof id !== "string" ||
          id.length !== SDK_CONSTANTS.FUTURE_REQUEST_ID_LENGTH ||
          !id.trim(),
      )
    ) {
      throw new AiraloException(
        "Expected 1 to 10 unique 25-character future order IDs",
      );
    }
  }
}

module.exports = FutureOrderService;
