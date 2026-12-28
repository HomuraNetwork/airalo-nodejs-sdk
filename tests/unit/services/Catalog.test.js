const { Airalo, AiraloStatic } = require("../../..");
const OAuthService = require("../../../src/services/OAuthService");
const config = { client_id: "test", client_secret: "test" };
afterEach(() => jest.restoreAllMocks());

test("look up an order with SIMs without placing an order", async () => {
  jest.spyOn(OAuthService.prototype, "current").mockReturnValue(true);
  jest
    .spyOn(OAuthService.prototype, "getAccessToken")
    .mockResolvedValue("token");
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValue(Response.json({ data: { id: 42 } }));
  await AiraloStatic.init(config);
  await expect(AiraloStatic.getOrder("../token")).rejects.toThrow(
    "Invalid order",
  );
  await expect(AiraloStatic.getOrder(42)).resolves.toEqual({
    data: { id: 42 },
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    "https://api.partners.airalo.com/v2/orders/42?include=sims",
    expect.objectContaining({
      method: "GET",
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    }),
  );
});

test("fresh catalog pages stay ordered, bounded and reject incomplete results", async () => {
  jest.spyOn(OAuthService.prototype, "current").mockReturnValue(true);
  jest
    .spyOn(OAuthService.prototype, "getAccessToken")
    .mockResolvedValue("token");
  const client = await new Airalo(config).initialize();
  let missing = false;
  const send = jest.spyOn(global, "fetch").mockImplementation(async (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    return Response.json({
      data: missing && page === 2 ? [] : [page],
      meta: { last_page: 4 },
    });
  });
  await expect(
    client.getPackagePages({ maxPages: 3, concurrency: 2 }),
  ).resolves.toMatchObject({
    data: [1, 2, 3],
    pagesCapped: true,
    pagesFetched: 3,
    pagesAvailable: 4,
  });
  expect(send).toHaveBeenCalledTimes(3);
  await expect(client.getPackagePages({ page: 3 })).resolves.toMatchObject({
    data: [3],
  });
  missing = true;
  await expect(client.getPackagePages({ concurrency: 1 })).rejects.toThrow(
    "Invalid package page",
  );
  expect(send).toHaveBeenCalledTimes(6);
});
