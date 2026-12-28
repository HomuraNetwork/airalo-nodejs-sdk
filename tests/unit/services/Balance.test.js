const { Airalo, AiraloStatic } = require("../../..");
const OAuthService = require("../../../src/services/OAuthService");

test("fetches fresh balances, distinguishing zero, missing accounts and malformed responses", async () => {
  const credentials = { client_id: "test", client_secret: "test" };
  jest.spyOn(OAuthService.prototype, "current").mockReturnValue(true);
  jest
    .spyOn(OAuthService.prototype, "getAccessToken")
    .mockResolvedValue("test");
  const balance = { amount: 0, currency: "USD" };
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      Response.json({
        data: { balances: { name: "balance", availableBalance: balance } },
      }),
    )
    .mockResolvedValueOnce(Response.json({ data: { balances: [] } }))
    .mockResolvedValueOnce(
      Response.json({
        data: {
          balances: { availableBalance: { amount: null, currency: "USD" } },
        },
      }),
    );
  try {
    const sdk = await new Airalo(credentials).initialize();
    await expect(sdk.getBalances()).resolves.toEqual([balance]);
    expect(send).toHaveBeenCalledWith(
      "https://api.partners.airalo.com/v2/balance",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer test" }),
      }),
    );
    await AiraloStatic.init(credentials);
    await expect(AiraloStatic.getBalances()).resolves.toEqual([]);
    await expect(sdk.getBalances()).rejects.toThrow("Invalid account balance");
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    jest.restoreAllMocks();
  }
});
