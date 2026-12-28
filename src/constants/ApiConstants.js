const API_CONSTANTS = {
  BASE_URL: {
    production: "https://api.partners.airalo.com/v2/",
  },
  ENDPOINTS: {
    TOKEN: "token",
    NOTIFICATIONS: "notifications",
    SIMULATOR: "simulator/webhook",
    PRODUCT_INFORMATION: "product-information",
    CHECK_DEVICE: "compatible-devices/check",
    BALANCE: "balance",
    PACKAGES: "packages",
    ORDERS_SLUG: "orders",
    ASYNC_ORDERS_SLUG: "orders-async",
    REFUND: "refund",
    SIMS: "sims",
    SIMS_BRAND: "brand",
    SIMS_USAGE: "usage",
    SIMS_TOPUPS: "topups",
    SIMS_PACKAGES: "packages",
    TOPUPS_SLUG: "orders/topups",
    VOUCHERS_SLUG: "voucher/airmoney",
    VOUCHERS_ESIM_SLUG: "voucher/esim",
    EXCHANGE_RATES_SLUG: "finance/exchange-rates",
    INSTRUCTIONS_SLUG: "instructions",
    FUTURE_ORDERS: "future-orders",
    CANCEL_FUTURE_ORDERS: "cancel-future-orders",
    COMPATIBLE_DEVICES_SLUG: "compatible-devices-lite",
  },
};

module.exports = API_CONSTANTS;
