const { Airalo, AiraloStatic, Cached, UsageError } = require("../../..");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const ids = Array.from({ length: 11 }, (_, i) =>
  String(8900000000000000000n + BigInt(i)),
);
const config = (client_id) => ({ client_id, client_secret: "fixture" });
const auth = (expires_in = 100) =>
  Response.json({ data: { access_token: "mock", expires_in } });
const usage = (remaining = 0) => Response.json({ data: { remaining } });
const force = { bypassCache: true };
let path, send;
beforeEach(async () => {
  path = await fs.mkdtemp(join(tmpdir(), "usage-"));
  jest.spyOn(Cached, "getCachePath").mockReturnValue(path);
  send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(auth())
    .mockImplementation(async () => usage());
});
afterEach(async () => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  await fs.rm(path, { recursive: true, force: true });
});
function clock() {
  jest.useFakeTimers();
  jest.spyOn(fs, "mkdir").mockResolvedValue();
  jest.spyOn(fs, "writeFile").mockResolvedValue();
  jest.spyOn(fs, "readFile").mockRejectedValue(new Error("miss"));
}
test("deduplicates, bounds workers and isolates missing, foreign and failed responses", async () => {
  const sdk = await new Airalo(config("partial")).initialize();
  let running = 0,
    peak = 0;
  send.mockImplementation(async (url) => {
    const i = ids.indexOf(url.split("/").at(-2));
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => {
      setTimeout(resolve, i === 0 ? 30 : 1);
    });
    running--;
    return [
      usage(),
      Response.json({}),
      Response.json({ data: { iccid: ids[0], remaining: 10 } }),
      Response.json({ message: "private" }, { status: 404 }),
      Response.json({ data: { status: "ACTIVE" } }),
    ][i];
  });
  const { results } = await sdk.getUsageBulk([ids[0], ...ids.slice(0, 5)], {
    concurrency: 2,
  });
  expect(results.map((r) => r.id)).toEqual(ids.slice(0, 5));
  expect(results.map((r) => r.ok)).toEqual([true, false, false, false, true]);
  expect(results[0].data).toEqual({ remaining: 0 });
  expect(results[1].error).toBeInstanceOf(UsageError);
  expect(results[2].error.code).toBe("USAGE_DATA_MISSING");
  expect(results[3].error.statusCode).toBe(404);
  expect(JSON.stringify(results)).not.toContain("private");
  expect(peak).toBe(2);
  expect(send).toHaveBeenCalledTimes(6);
});
test("single, legacy and static reads reuse cached data and coalesce forced reads", async () => {
  const sdk = await new Airalo(config("reuse")).initialize();
  await AiraloStatic.init(config("reuse"));
  const id = ids[0];
  await sdk.getSimUsage(id);
  expect(
    (await AiraloStatic.getUsageBulk([id])).results[0].data.remaining,
  ).toBe(0);
  send.mockImplementation(async () => usage(2));
  await Promise.all([
    sdk.getUsageBulk([id], force),
    AiraloStatic.getUsageBulk([id], force),
  ]);
  expect((await sdk.getSimUsageBulk([id]))[id].remaining).toBe(2);
  expect(send).toHaveBeenCalledTimes(3);
});
test("invalid IDs and options fail before any usage reads", async () => {
  const sdk = await new Airalo(config("invalid")).initialize();
  await expect(sdk.getUsageBulk([ids[0], "bad"])).rejects.toThrow();
  await expect(sdk.getUsageBulk(ids, { concurrency: 6 })).rejects.toThrow();
  expect(() => new Airalo({ ...config("rate"), usagePerSecond: 6 })).toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
test("delayed refresh cannot compress two concurrent batches into a burst", async () => {
  clock();
  const sdk = await new Airalo(config("refresh")).initialize();
  jest.advanceTimersByTime(91000);
  const times = [];
  send
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 1200);
      });
      return auth();
    })
    .mockImplementation(async () => {
      times.push(Date.now());
      return usage();
    });
  const all = Promise.all([
    sdk.getUsageBulk(ids.slice(0, 5), force),
    sdk.getUsageBulk(ids.slice(5, 10), force),
  ]);
  await jest.advanceTimersByTimeAsync(2199);
  expect(times).toHaveLength(5);
  await jest.advanceTimersByTimeAsync(1);
  await all;
  expect(times[5] - times[4]).toBeGreaterThanOrEqual(1000);
  expect(send).toHaveBeenCalledTimes(12);
});
test("forced reads respect ten per ICCID per minute independently of history", async () => {
  clock();
  const sdk = await new Airalo(config("minute")).initialize();
  for (let i = 0; i < 10; i++) {
    await sdk.getUsageBulk([ids[0]], force);
    if (i === 4) jest.advanceTimersByTime(1000);
  }
  const pending = sdk.getUsageBulk([ids[0]], force);
  await sdk.getSimPackageHistory(ids[0]);
  expect(send.mock.lastCall[0]).toMatch(/packages$/);
  await jest.advanceTimersByTimeAsync(58999);
  expect(send).toHaveBeenCalledTimes(12);
  await jest.advanceTimersByTimeAsync(1);
  await pending;
  expect(send).toHaveBeenCalledTimes(13);
});
test("maintenance stops a queued batch at the configured lower rate", async () => {
  clock();
  let stopped = false;
  const error = Object.assign(new Error("paused"), {
    code: "MAINTENANCE_DISPATCH_STOPPED",
  });
  const sdk = await new Airalo({
    ...config("paused"),
    usagePerSecond: 1,
    beforeRequest() {
      if (stopped) throw error;
    },
  }).initialize();
  const done = expect(sdk.getUsageBulk(ids, force)).rejects.toBe(error);
  await jest.advanceTimersByTimeAsync(10);
  stopped = true;
  await jest.advanceTimersByTimeAsync(1000);
  await done;
  expect(send).toHaveBeenCalledTimes(2);
});
test("aborting one waiter preserves a shared GET, aborting the last stops the transport", async () => {
  clock();
  const sdk = await new Airalo(config("cancel")).initialize();
  send.mockImplementation(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
    return usage();
  });
  const first = new AbortController();
  const done = expect(
    sdk.getUsageBulk([ids[0]], { ...force, signal: first.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  const other = sdk.getUsageBulk([ids[0]], force);
  await jest.advanceTimersByTimeAsync(10);
  first.abort();
  await done;
  expect(send.mock.lastCall[1].signal.aborted).toBe(false);
  await jest.advanceTimersByTimeAsync(500);
  expect((await other).results[0].ok).toBe(true);
  const last = new AbortController();
  const cancelled = expect(
    sdk.getUsageBulk(ids, { ...force, signal: last.signal, concurrency: 1 }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await jest.advanceTimersByTimeAsync(10);
  last.abort();
  await cancelled;
  expect(send.mock.lastCall[1].signal.aborted).toBe(true);
  expect(send).toHaveBeenCalledTimes(3);
});

test("malformed usage is not cached and unrelated payload is excluded", async () => {
  const sdk = await new Airalo(config("badpayload")).initialize();
  send
    .mockResolvedValueOnce(Response.json({ data: { message: "private" } }))
    .mockResolvedValueOnce(
      Response.json({ data: { remaining: 42, extra: [{ iccid: ids[1] }] } }),
    );
  const [id] = ids;
  expect((await sdk.getUsageBulk([id])).results[0].ok).toBe(false);
  expect((await sdk.getUsageBulk([id])).results).toEqual([
    { id, ok: true, data: { remaining: 42 } },
  ]);
  expect(send).toHaveBeenCalledTimes(3);
});

test("empty batch returns no results while the legacy method keeps its validation", async () => {
  const sdk = await new Airalo(config("empty")).initialize();
  await expect(sdk.getUsageBulk([])).resolves.toEqual({ results: [] });
  await expect(sdk.getSimUsageBulk([])).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});

test.each([429, 503])(
  "HTTP %i preserves successes and defers queued and unclaimed IDs across workers",
  async (status) => {
    clock();
    const sdk = await new Airalo({
      ...config("defer" + status),
      usagePerSecond: 3,
    }).initialize();
    const start = Date.now();
    send
      .mockImplementationOnce(async () =>
        Response.json({
          data: { remaining: 0, updated_at: "2026-03-01T09:00:00Z" },
        }),
      )
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        return Response.json({}, { status, headers: { "Retry-After": "7" } });
      })
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 60);
        });
        return usage(3);
      });
    const done = sdk.getUsageBulk(ids, { ...force, concurrency: 4 });
    await jest.advanceTimersByTimeAsync(1000);
    const { results } = await done;
    expect(results.map((r) => r.id)).toEqual(ids);
    expect(results[0].data).toEqual({
      remaining: 0,
      updated_at: "2026-03-01T09:00:00Z",
    });
    expect(results[1].error).toMatchObject({
      code: "USAGE_REQUEST_FAILED",
      statusCode: status,
      retryAt: start + 7020,
    });
    expect(results[2].data).toEqual({ remaining: 3 });
    for (const item of results.slice(3)) {
      expect(item.error).toBeInstanceOf(UsageError);
      expect(item.error).toMatchObject({
        code: "USAGE_DEFERRED",
        retryAt: start + 7020,
      });
    }
    const next = await sdk.getUsageBulk([ids[9]], force);
    expect(next.results[0].error.code).toBe("USAGE_DEFERRED");
    expect(send).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(6020);
    expect((await sdk.getUsageBulk([ids[9]], force)).results[0].ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(5);
  },
);

test.each([91000, 101000])(
  "auth cooldown after %i ms defers every unsent ID even during early refresh",
  async (elapsed) => {
    clock();
    const sdk = await new Airalo(config("hold" + elapsed)).initialize();
    jest.advanceTimersByTime(elapsed);
    send.mockResolvedValueOnce(
      Response.json({}, { status: 429, headers: { "Retry-After": "17" } }),
    );
    const retryAt = Date.now() + 17000;
    const { results } = await sdk.getUsageBulk(ids, {
      ...force,
      concurrency: 3,
    });
    expect(results).toHaveLength(ids.length);
    for (const item of results)
      expect(item.error).toMatchObject({
        code: "USAGE_DEFERRED",
        requestCode: "AUTH_RATE_LIMIT",
        statusCode: 429,
        retryAt,
      });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.every(([url]) => url.endsWith("/token"))).toBe(true);
    if (elapsed === 91000) {
      await sdk.getSimUsage(ids[0]);
      expect(send).toHaveBeenCalledTimes(3);
    }
  },
);

test("mid-batch auth rejection and token cache failure preserve AUTH requestCode on deferred items", async () => {
  clock();
  const sdk = await new Airalo(config("authdiag")).initialize();
  jest.advanceTimersByTime(101000);
  send.mockResolvedValueOnce(Response.json({}, { status: 401 }));
  const { results } = await sdk.getUsageBulk(ids.slice(0, 3), {
    ...force,
    concurrency: 2,
  });
  for (const item of results) {
    expect(item.error).toMatchObject({
      code: "USAGE_DEFERRED",
      requestCode: "AUTH_REJECTED",
      statusCode: 401,
    });
  }
  // Subsequent batch during cooldown also preserves AUTH diagnostic metadata.
  const duringCooldown = await sdk.getUsageBulk([ids[4]], force);
  expect(duringCooldown.results[0].error).toMatchObject({
    code: "USAGE_DEFERRED",
    requestCode: "AUTH_REJECTED",
    statusCode: 401,
  });
});

test("a single-card 429 pauses new batches across ICCIDs without blocking legacy reads", async () => {
  clock();
  const sdk = await new Airalo(config("single429")).initialize();
  send.mockResolvedValueOnce(Response.json({}, { status: 429 }));
  await expect(sdk.getSimUsage(ids[0])).rejects.toMatchObject({
    statusCode: 429,
  });
  const { results } = await sdk.getUsageBulk(ids.slice(1), force);
  expect(
    results.every(
      (r) =>
        r.error.code === "USAGE_DEFERRED" &&
        r.error.retryAt === Date.now() + 60000,
    ),
  ).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect((await sdk.getSimUsageBulk([ids[1]]))[ids[1]]).toEqual({
    remaining: 0,
  });
});
