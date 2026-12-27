const AiraloException = require("../exceptions/AiraloException");
const API_CONSTANTS = require("../constants/ApiConstants");

class BalanceService {
  constructor(config, httpClient, accessToken) {
    this.url = config.getUrl() + API_CONSTANTS.ENDPOINTS.BALANCE;
    this.httpClient = httpClient;
    this.accessToken = accessToken;
  }

  async getBalances() {
    const response = await this.httpClient
      .setHeaders([`Authorization: Bearer ${this.accessToken}`])
      .get(this.url);
    // Airalo documents a single object for a balance and an empty array for no account.
    const balances = response?.data?.balances;
    const accounts = Array.isArray(balances) ? balances : [balances];
    return accounts.map((account) => {
      const balance = account?.availableBalance;
      if (
        !Number.isFinite(balance?.amount) ||
        typeof balance.currency !== "string" ||
        !/^[A-Z]{3}$/.test(balance.currency)
      ) {
        throw new AiraloException("Invalid account balance");
      }
      return { amount: balance.amount, currency: balance.currency };
    });
  }
}

module.exports = BalanceService;
