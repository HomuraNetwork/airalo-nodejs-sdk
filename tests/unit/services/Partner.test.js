const { Airalo, AiraloStatic } = require("../../..");
const OAuthService = require("../../../src/services/OAuthService");
const credentials = { client_id: "test", client_secret: "test" };
const iccid = "8900000000000000001";
const url = "https://example.invalid/api/webhooks/airalo";
let send, sdk;
beforeEach(async () => {
  jest.spyOn(OAuthService.prototype, "current").mockReturnValue(true);
  jest
    .spyOn(OAuthService.prototype, "getAccessToken")
    .mockResolvedValue("test");
  send = jest
    .spyOn(global, "fetch")
    .mockImplementation(async () => Response.json({ data: [] }));
  sdk = await new Airalo(credentials).initialize();
});
afterEach(() => jest.restoreAllMocks());
test("order filters and single-page metadata", async () => {
  send.mockResolvedValueOnce(
    Response.json({ data: [], meta: { last_page: 1 } }),
  );
  await sdk.getOrders({ description: "Order #1", iccid });
  const { searchParams, pathname } = new URL(send.mock.calls[0][0]);
  expect(pathname).toBe("/v2/orders");
  expect(searchParams.get("filter[description]")).toBe("Order #1");
  expect(searchParams.get("filter[iccid]")).toBe(iccid);
  expect(searchParams.get("include")).toBe("sims,status");
});
test("webhook management and simulation", async () => {
  await AiraloStatic.init(credentials);
  const type = "webhook_credit_limit";
  const entry = { type, contact_point: url };
  send.mockResolvedValueOnce(Response.json({ data: { notification: entry } }));
  await expect(AiraloStatic.getNotifications()).resolves.toEqual([entry]);
  await sdk.subscribeNotification(type, url);
  await sdk.simulateNotification("webhook_low_data", url, iccid);
  await sdk.unsubscribeNotification(type);
  expect(
    send.mock.calls.map(([u, o]) => [o.method, new URL(u).pathname]),
  ).toEqual([
    ["GET", "/v2/notifications/opt-in"],
    ["POST", "/v2/notifications/opt-in"],
    ["POST", "/v2/simulator/webhook"],
    ["POST", "/v2/notifications/opt-out"],
  ]);
  expect(JSON.parse(send.mock.calls[1][1].body).levels).toEqual([
    50, 70, 80, 90,
  ]);
  expect(JSON.parse(send.mock.calls[2][1].body).type).toBe("data_90");
  await expect(sdk.unsubscribeNotification("no")).rejects.toThrow();
});
test("product and SIM identity, compatibility result", async () => {
  const info = {
    package_id: "test",
    version_hash: "hash",
    is_fair_usage_policy: true,
  };
  send
    .mockResolvedValueOnce(Response.json({ data: info }))
    .mockResolvedValueOnce(Response.json({ data: { iccid } }))
    .mockResolvedValueOnce(Response.json({ data: { supported: false } }));
  await expect(sdk.getProductInformation("test")).resolves.toEqual(info);
  await expect(sdk.getSim(iccid)).resolves.toEqual({ iccid });
  await expect(sdk.checkDevice("model")).resolves.toBe(false);
  expect(send.mock.calls.map(([u]) => new URL(u).pathname)).toEqual([
    "/v2/packages/test/product-information",
    "/v2/sims/" + iccid,
    "/v2/compatible-devices/check",
  ]);
  await expect(sdk.getSim(iccid)).rejects.toThrow();
  await expect(sdk.getProductInformation("test")).rejects.toThrow();
});
test.each([
  { fair_usage_policy: 42 },
  { throttle_threshold_mb: "five" },
  { throttled_download_speed_mbit: {} },
  { pib_version: 1.5 },
])("reject malformed product details %j", async (invalid) => {
  send.mockResolvedValueOnce(
    Response.json({
      data: {
        package_id: "test",
        version_hash: "hash",
        is_fair_usage_policy: true,
        ...invalid,
      },
    }),
  );
  await expect(sdk.getProductInformation("test")).rejects.toThrow(
    "Invalid product information",
  );
});
