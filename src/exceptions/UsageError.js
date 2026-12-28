const AiraloException = require("./AiraloException");

// Keep provider bodies, request headers and arbitrary transport messages out of results.
class UsageError extends AiraloException {
  constructor(error) {
    super(error ? "Usage request failed" : "Missing or invalid usage data");
    this.name = "UsageError";
    if (error?.code === "USAGE_DEFERRED" && Number.isFinite(error.retryAt)) {
      this.code = "USAGE_DEFERRED";
      this.message = "Usage deferred";
      this.retryAt = error.retryAt;
      if (Number.isInteger(error?.statusCode))
        this.statusCode = error.statusCode;
      if (
        typeof error?.requestCode === "string" &&
        /^(AUTH_[A-Z_]+|ETIMEDOUT|RATE_LIMIT|RATE_WAIT)$/.test(
          error.requestCode,
        )
      )
        this.requestCode = error.requestCode;
      return;
    }
    this.code = error ? "USAGE_REQUEST_FAILED" : "USAGE_DATA_MISSING";
    if (Number.isInteger(error?.statusCode)) this.statusCode = error.statusCode;
    if (Number.isFinite(error?.retryAt)) this.retryAt = error.retryAt;
    if (
      typeof error?.code === "string" &&
      /^(AUTH_[A-Z_]+|ETIMEDOUT|RATE_LIMIT|RATE_WAIT)$/.test(error.code)
    )
      this.requestCode = error.code;
  }
}
module.exports = UsageError;
