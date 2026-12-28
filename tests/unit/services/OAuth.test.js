const { Airalo, AiraloStatic, Cached } = require("../../..");
const config = { client_id: "alpha", client_secret: "secret" };
const auth = (token, expires_in = 86400) =>
  Response.json({ data: { access_token: token, expires_in } });
const order = () => Response.json({ data: { id: 1 } });
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("instances share authentication in memory and refresh before expiry", async () => {
  jest.useFakeTimers();
  const disk = jest.spyOn(Cached, "get");
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(auth("old", 100))
    .mockResolvedValueOnce(auth("fresh"))
    .mockImplementation(async () => order());
  const [a, b] = await Promise.all([
    new Airalo(config).initialize(),
    new Airalo(config).initialize(),
  ]);
  expect(send).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(91000);
  await Promise.all([a.getOrder(1), b.getOrder(1)]);
  expect(send).toHaveBeenCalledTimes(4);
  for (const [, opts] of send.mock.calls.slice(2))
    expect(opts.headers.Authorization).toBe("Bearer fresh");
  expect(disk).not.toHaveBeenCalled();
});

test("static account switches replace services and a failed switch disables dispatch", async () => {
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(auth("first"))
    .mockResolvedValueOnce(order())
    .mockResolvedValueOnce(auth("second"))
    .mockResolvedValueOnce(order())
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  await AiraloStatic.init({ ...config, client_id: "first" });
  await AiraloStatic.getOrder(1);
  await AiraloStatic.init({ ...config, client_id: "second" });
  await AiraloStatic.getOrder(1);
  expect(send.mock.calls[1][1].headers.Authorization).toBe("Bearer first");
  expect(send.mock.calls[3][1].headers.Authorization).toBe("Bearer second");
  await expect(
    AiraloStatic.init({ ...config, client_id: "third" }),
  ).rejects.toMatchObject({ statusCode: 401 });
  await expect(AiraloStatic.order("pkg", 1)).rejects.toThrow("not initialized");
  expect(send).toHaveBeenCalledTimes(5);
});

test("a 401 invalidates only the current token and never replays a write", async () => {
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(auth("expired"))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(auth("new"))
    .mockResolvedValueOnce(order());
  const client = await new Airalo({
    ...config,
    client_id: "revoked",
  }).initialize();
  await expect(client.order("pkg", 1)).rejects.toMatchObject({
    statusCode: 401,
  });
  expect(send).toHaveBeenCalledTimes(2);
  await client.getOrder(1);
  expect(send.mock.calls[3][1].headers.Authorization).toBe("Bearer new");
});

test("invalid tokens are never cached", async () => {
  const client = new Airalo({ ...config, client_id: "missing" });
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ data: {} }))
    .mockResolvedValueOnce(auth("ok"));
  await expect(client.initialize()).rejects.toThrow("Access token not found");
  await client.initialize();
  expect(send).toHaveBeenCalledTimes(2);
});

test("an older initialization cannot overwrite a more recent account", async () => {
  let resolveFirst;
  const firstResponse = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const send = jest
    .spyOn(global, "fetch")
    .mockReturnValueOnce(firstResponse)
    .mockResolvedValueOnce(auth("latest"))
    .mockResolvedValueOnce(order());
  const first = AiraloStatic.init({ ...config, client_id: "slow" });
  await AiraloStatic.init({ ...config, client_id: "fast" });
  resolveFirst(auth("stale"));
  await expect(first).rejects.toThrow("superseded");
  await AiraloStatic.getOrder(1);
  expect(send.mock.lastCall[1].headers.Authorization).toBe("Bearer latest");
});
