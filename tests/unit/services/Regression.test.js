const { createHmac } = require("node:crypto");
const { Airalo, AiraloStatic, Cached } = require("../../..");
const OAuthService = require("../../../src/services/OAuthService");
const credentials = { client_id: "regression", client_secret: "placeholder" };
const iccid = "89012345678901234567";
let sdk, send;
beforeEach(async () => {
  jest.spyOn(OAuthService.prototype, "current").mockReturnValue(true);
  jest
    .spyOn(OAuthService.prototype, "getAccessToken")
    .mockResolvedValue("token");
  send = jest.spyOn(global, "fetch").mockImplementation(async () => {
    throw new Error("unexpected request");
  });
  sdk = await new Airalo(credentials).initialize();
  await AiraloStatic.init(credentials);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("webhook validation uses exact bytes and handles malformed signatures", async () => {
  const raw = Buffer.from('{ "path": "/a/b" }\n');
  const hash = createHmac("sha512", credentials.client_secret)
    .update(raw)
    .digest("hex");
  for (const api of [sdk, AiraloStatic]) {
    await expect(api.verifyWebhookSignature(hash, raw)).resolves.toBe(true);
    await expect(
      api.verifyWebhookSignature(hash, raw.toString()),
    ).resolves.toBe(true);
    await expect(
      api.verifyWebhookSignature(hash, raw.toString().trim()),
    ).resolves.toBe(false);
    await expect(api.verifyWebhookSignature("short", raw)).resolves.toBe(false);
    await expect(
      api.verifyWebhookSignature(hash, JSON.parse(raw)),
    ).resolves.toBe(false);
  }
  expect(send).not.toHaveBeenCalled();
});

test("bulk usage reads successful ICCIDs from cache and retries only failures", async () => {
  jest.useFakeTimers();
  const cache = new Map();
  jest.spyOn(Cached, "get").mockImplementation(async (work, key) => {
    if (!cache.has(key)) cache.set(key, await work());
    return cache.get(key);
  });
  const other = "89012345678901234568";
  send
    .mockResolvedValueOnce(Response.json({ data: { remaining: 3 } }))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ data: { remaining: 4 } }));
  const first = await sdk.getSimUsageBulk([iccid, other, iccid]);
  expect(first[other]).toMatchObject({ statusCode: 429 });
  expect(send).toHaveBeenCalledTimes(2);
  expect(first[other].retryAt).toBe(Date.now() + 60000);
  jest.advanceTimersByTime(60000);
  const second = await AiraloStatic.getSimUsageBulk([other, iccid]);
  expect(second).toEqual({
    [iccid]: { remaining: 3 },
    [other]: { remaining: 4 },
  });
  await sdk.getSimUsage(other);
  expect(send).toHaveBeenCalledTimes(3);
  await expect(sdk.getSimUsageBulk([iccid, "bad"])).rejects.toThrow();
});

test("bulk preflight and ambiguous errors never resubmit orders", async () => {
  send.mockImplementation(async () =>
    Response.json({ meta: { code: 83 } }, { status: 422 }),
  );
  await expect(sdk.orderBulk({ good: 1, bad: 1.5 })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const details = {
    statusCode: 422,
    providerCode: "83",
    requiresOrderLookup: true,
  };
  await expect(sdk.order("pkg", 1)).rejects.toMatchObject(details);
  for (const result of [
    await AiraloStatic.orderBulk({ pkg: 1 }),
    await sdk.orderAsyncBulk({ pkg: 1 }),
    await sdk.orderBulkWithEmailSimShare(
      { pkg: 1 },
      { to_email: "a@example.com", sharing_option: ["link"] },
    ),
  ]) {
    expect(result.pkg.data).toMatchObject(details);
  }
  expect(send).toHaveBeenCalledTimes(4);
});

test("catalog preserves prices without operator countries and honors custom language", async () => {
  const prices = { net_price: { EUR: 3 } };
  const item = { id: "test", prices };
  const group = { country_code: "FR", operators: [{ packages: [item] }] };
  send.mockImplementation(async () =>
    Response.json({ data: [group], meta: { last_page: 1 } }),
  );
  jest.spyOn(Cached, "get").mockImplementation((work) => work());
  expect((await sdk.getAllPackages(true)).data[0]).toMatchObject({
    prices,
    countries: ["FR"],
  });
  expect(send.mock.calls[0][1].headers["Accept-Language"]).toBe("en");
  await AiraloStatic.init({
    ...credentials,
    http_headers: ["accept-language: fr"],
  });
  await AiraloStatic.getPackagePages();
  expect(
    new Headers(send.mock.calls[1][1].headers).get("Accept-Language"),
  ).toBe("fr");
});

test("SIM and future order lists encode documented filters on both clients", async () => {
  send.mockImplementation(async () =>
    Response.json({ data: [], meta: { last_page: 1 } }),
  );
  for (const api of [sdk, AiraloStatic]) {
    await api.getSims({ iccid: "123", include: "order.status", page: 2 });
    const sims = new URL(send.mock.lastCall[0]);
    expect(sims.pathname).toBe("/v2/sims");
    expect(sims.searchParams.get("filter[iccid]")).toBe("123");
    await api.getFutureOrders({
      status: "retry",
      fromDueDate: "2027-03-01 10:00",
    });
    const future = new URL(send.mock.lastCall[0]);
    expect(future.pathname).toBe("/v2/future-orders");
    expect(future.searchParams.get("from_due_date")).toBe("2027-03-01 10:00");
    await expect(api.getSims({ include: "bad" })).rejects.toThrow();
    await expect(api.getFutureOrders({ status: "bad" })).rejects.toThrow();
  }
  expect(send).toHaveBeenCalledTimes(4);
});

test("brand update uses multipart PUT including explicit unbranding", async () => {
  for (const [api, brand] of [
    [sdk, "Test"],
    [AiraloStatic, null],
  ]) {
    send.mockResolvedValueOnce(
      Response.json({ data: { brand_settings_name: brand } }),
    );
    await api.updateSimBrand(iccid, brand);
    const [url, opts] = send.mock.lastCall;
    expect(url).toContain("/sims/" + iccid + "/brand");
    expect(opts.method).toBe("PUT");
    const form = await new Response(opts.body, {
      headers: opts.headers,
    }).formData();
    expect(form.get("brand_settings_name")).toBe(brand ?? "");
    await expect(api.updateSimBrand(iccid, " ")).rejects.toThrow();
  }
  expect(send).toHaveBeenCalledTimes(2);
});

test("async order notifications can be subscribed and removed", async () => {
  send.mockImplementation(async () => Response.json({ data: {} }));
  await sdk.subscribeNotification("async_orders", "https://example.org");
  expect(JSON.parse(send.mock.lastCall[1].body).type).toBe("async_orders");
  await AiraloStatic.unsubscribeNotification("async_orders");
  expect(send.mock.lastCall[0]).toContain("/opt-out");
  await expect(
    sdk.subscribeNotification("async_orders", "invalid"),
  ).rejects.toThrow("HTTPS");
});

test("additional order filters and simulator variants match the wire format", async () => {
  send.mockImplementation(async () =>
    Response.json({ data: [], meta: { last_page: 1 } }),
  );
  await sdk.getOrders({ status: "failed", code: "test", limit: 2 });
  const params = new URL(send.mock.lastCall[0]).searchParams;
  expect(params.get("filter[order_status]")).toBe("failed");
  expect(params.get("filter[code]")).toBe("test");
  await expect(AiraloStatic.getOrders({ status: "wrong" })).rejects.toThrow();
  await AiraloStatic.simulateNotification("async_orders");
  expect(JSON.parse(send.mock.lastCall[1].body)).toEqual({
    event: "async_order_notification",
  });
  await sdk.simulateNotification(
    "webhook_low_data",
    undefined,
    iccid,
    "expire_1",
  );
  expect(JSON.parse(send.mock.lastCall[1].body).type).toBe("expire_1");
  await expect(
    sdk.simulateNotification("webhook_credit_limit", undefined, iccid, 12),
  ).rejects.toThrow();
});
