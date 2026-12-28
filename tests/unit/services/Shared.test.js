const { Airalo, Cached } = require("../../..");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const config = { client_id: "shared", client_secret: "secret" };
const token = (access_token, expires_in = 100) =>
  Response.json({ data: { access_token, expires_in } });
function storage() {
  const rows = new Map();
  let tail = Promise.resolve();
  return {
    rows,
    adapter: () => ({
      async read(key) {
        return rows.get(key) ?? null;
      },
      update(key, change, signal) {
        const job = tail.then(async () => {
          signal.throwIfAborted();
          const next = await change(rows.get(key) ?? null);
          signal.throwIfAborted();
          rows.set(key, next);
          return next;
        });
        tail = job.catch(() => {});
        return job;
      },
    }),
  };
}
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});
test("separate adapter clients coordinate cold starts, restart and late rejection", async () => {
  const db = storage();
  const start = () =>
    new Airalo({ ...config, tokenCache: db.adapter() }).initialize();
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"))
    .mockResolvedValueOnce(token("old"))
    .mockResolvedValueOnce(token("new", 200000));
  const [a, b] = await Promise.all([start(), start()]);
  await start();
  expect(send).toHaveBeenCalledTimes(1);
  await a.oauth.invalidate("old");
  await start();
  await b.oauth.invalidate("old");
  const latest = await start();
  expect(latest.token).toBe("new");
  expect(send).toHaveBeenCalledTimes(2);
  expect([...db.rows.values()][0].expiresAt).toBeLessThanOrEqual(
    Date.now() + 86400000,
  );
});
test("early network failure permits only the remaining real lifetime", async () => {
  jest.useFakeTimers();
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"))
    .mockResolvedValueOnce(token("short", 10))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(Response.json({ data: { id: 1 } }));
  const sdk = await new Airalo({ ...config, client_id: "short" }).initialize();
  jest.advanceTimersByTime(9100);
  await sdk.getOrder(1);
  expect(send.mock.lastCall[1].headers.Authorization).toBe("Bearer short");
  jest.advanceTimersByTime(1000);
  await expect(sdk.getOrder(1)).rejects.toMatchObject({
    code: "AUTH_COOLDOWN",
  });
  expect(send).toHaveBeenCalledTimes(3);
});
test("429 cooldown survives restart even without JSON", async () => {
  jest.useFakeTimers();
  const db = storage();
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"))
    .mockResolvedValue(
      new Response("", { status: 429, headers: { "Retry-After": "42" } }),
    );
  const start = () =>
    new Airalo({ ...config, tokenCache: db.adapter() }).initialize();
  const retryAt = Date.now() + 42000;
  await expect(start()).rejects.toMatchObject({
    code: "AUTH_RATE_LIMIT",
    retryAt,
  });
  await expect(start()).rejects.toMatchObject({
    code: "AUTH_COOLDOWN",
    retryAt,
  });
  expect(send).toHaveBeenCalledTimes(1);
});
test("adapter outage fails closed and suppresses repeated attempts", async () => {
  const send = jest.spyOn(global, "fetch").mockRejectedValue(new Error());
  const read = jest.fn().mockRejectedValue(new Error());
  const sdk = new Airalo({
    ...config,
    tokenCache: { read, update: jest.fn() },
  });
  for (let i = 0; i < 2; i++)
    await expect(sdk.initialize()).rejects.toMatchObject({
      code: "AUTH_CACHE",
    });
  expect(read).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});
test("slow refresh cannot compress PIB dispatch windows", async () => {
  jest.useFakeTimers();
  const times = [];
  jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"))
    .mockResolvedValueOnce(token("old", 10))
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 1200);
      });
      return token("new");
    })
    .mockImplementation(async () => {
      times.push(Date.now());
      return Response.json({
        data: {
          package_id: "pkg",
          version_hash: "v",
          is_fair_usage_policy: false,
        },
      });
    });
  const sdk = await new Airalo({
    ...config,
    client_id: "slowpib",
  }).initialize();
  jest.advanceTimersByTime(9100);
  const calls = Promise.all(
    Array.from({ length: 10 }, () => sdk.getProductInformation("pkg")),
  );
  await jest.advanceTimersByTimeAsync(2199);
  expect(times).toHaveLength(5);
  await jest.advanceTimersByTimeAsync(1);
  await calls;
  expect(times[5] - times[4]).toBeGreaterThanOrEqual(1000);
});
test("maintenance interrupts a queued request", async () => {
  jest.useFakeTimers();
  let stopped = false;
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"))
    .mockResolvedValueOnce(token("old"))
    .mockImplementation(async () =>
      Response.json({
        data: {
          package_id: "pkg",
          version_hash: "v",
          is_fair_usage_policy: false,
        },
      }),
    );
  const sdk = await new Airalo({
    ...config,
    client_id: "stop",
    checkReady: async () => {
      if (stopped) throw new Error("maintenance");
    },
  }).initialize();
  const calls = Promise.allSettled(
    Array.from({ length: 6 }, () => sdk.getProductInformation("pkg")),
  );
  await jest.advanceTimersByTimeAsync(10);
  stopped = true;
  await jest.advanceTimersByTimeAsync(500);
  expect((await calls)[5].reason.message).toBe("maintenance");
  expect(send).toHaveBeenCalledTimes(6);
});
test("usage reads merge through corrupt files, skip empty results and isolate headers and credentials", async () => {
  const path = await fs.mkdtemp(join(tmpdir(), "sdk-"));
  jest.spyOn(Cached, "getCachePath").mockReturnValue(path);
  const iccid = "8900000000000000001";
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"))
    .mockImplementation(async (url) =>
      url.endsWith("/token")
        ? token("value")
        : Response.json({ data: { remaining: 1 } }),
    );
  try {
    const start = (options) =>
      new Airalo({ ...config, client_id: "usage", ...options }).initialize();
    const first = await start();
    send.mockResolvedValueOnce(Response.json({ data: {} }));
    await first.getSimUsage(iccid);
    await Promise.all([first.getSimUsage(iccid), first.getSimUsage(iccid)]);
    expect(send).toHaveBeenCalledTimes(3);
    const [file] = await fs.readdir(path);
    await fs.writeFile(join(path, file), "{");
    await Promise.all([first.getSimUsage(iccid), first.getSimUsage(iccid)]);
    expect(send).toHaveBeenCalledTimes(4);
    await first.oauth.invalidate("value");
    send.mockResolvedValueOnce(token("rotated"));
    await (await start()).getSimUsage(iccid);
    expect(send).toHaveBeenCalledTimes(5);
    await (
      await start({ http_headers: ["Accept-Language: fr"] })
    ).getSimUsage(iccid);
    await (await start({ client_secret: "other" })).getSimUsage(iccid);
    expect(send).toHaveBeenCalledTimes(8);
  } finally {
    await fs.rm(path, { recursive: true, force: true });
  }
});

test("queued PIB dispatch replaces a token expiring during the wait", async () => {
  jest.useFakeTimers();
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(token("old", 1))
    .mockImplementation(async (url) =>
      url.endsWith("/token")
        ? token("replacement")
        : Response.json({
            data: {
              package_id: "pkg",
              version_hash: "v",
              is_fair_usage_policy: false,
            },
          }),
    );
  const sdk = await new Airalo({
    ...config,
    client_id: "queue",
    pibPerSecond: 1,
  }).initialize();
  const calls = Promise.all([
    sdk.getProductInformation("pkg"),
    sdk.getProductInformation("pkg"),
  ]);
  await jest.advanceTimersByTimeAsync(1000);
  await calls;
  expect(send.mock.lastCall[1].headers.Authorization).toBe(
    "Bearer replacement",
  );
  expect(send).toHaveBeenCalledTimes(4);
});
test("a 429 write is never replayed and blocks another submission until retryAt", async () => {
  jest.useFakeTimers();
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(token("ok"))
    .mockImplementation(async () =>
      Response.json(
        {},
        {
          status: 429,
          headers: {
            "Retry-After": new Date(Date.now() + 30000).toUTCString(),
          },
        },
      ),
    );
  const sdk = await new Airalo({ ...config, client_id: "write" }).initialize();
  const retryAt = Math.floor(Date.now() / 1000) * 1000 + 30000;
  for (let i = 0; i < 2; i++)
    await expect(sdk.order("pkg", 1)).rejects.toMatchObject({
      statusCode: 429,
      retryAt,
    });
  expect(send).toHaveBeenCalledTimes(2);
});
test("stalled shared lock times out without authenticating", async () => {
  jest.useFakeTimers();
  const send = jest.spyOn(global, "fetch").mockRejectedValue(new Error());
  const tokenCache = {
    read: async () => null,
    update: () => new Promise(() => {}),
  };
  const result = expect(
    new Airalo({
      ...config,
      tokenCache,
      tokenCacheTimeoutMs: 100,
    }).initialize(),
  ).rejects.toMatchObject({ code: "AUTH_CACHE" });
  await jest.advanceTimersByTimeAsync(100);
  await result;
  expect(send).not.toHaveBeenCalled();
});

test.each([30, 0])(
  "shared positive cache rechecks after %i seconds",
  async (seconds) => {
    jest.useFakeTimers();
    const tokenCache = storage().adapter();
    const read = jest.spyOn(tokenCache, "read");
    const send = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(token("a"))
      .mockImplementation(async () => Response.json({ data: { id: 1 } }));
    const options = { ...config, client_id: "hot" + seconds, tokenCache };
    if (!seconds) options.tokenCacheRecheckSeconds = 0;
    const sdk = await new Airalo(options).initialize();
    await sdk.getOrder(1);
    await (await new Airalo(options).initialize()).getOrder(2);
    expect(read).toHaveBeenCalledTimes(seconds ? 1 : 4);
    jest.advanceTimersByTime(30000);
    await sdk.getOrder(3);
    expect(read).toHaveBeenCalledTimes(seconds ? 2 : 5);
    expect(send).toHaveBeenCalledTimes(4);
  },
);

test("expiry and local rejection bypass the hot cache", async () => {
  jest.useFakeTimers();
  const tokenCache = storage().adapter();
  const read = jest.spyOn(tokenCache, "read");
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("unexpected"))
    .mockResolvedValueOnce(token("a", 5))
    .mockResolvedValueOnce(token("b"))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(token("c"))
    .mockResolvedValueOnce(Response.json({ data: { id: 1 } }));
  const sdk = await new Airalo({
    ...config,
    client_id: "local401",
    tokenCache,
  }).initialize();
  jest.advanceTimersByTime(5100);
  await expect(sdk.order("pkg", 1)).rejects.toMatchObject({ statusCode: 401 });
  await sdk.getOrder(1);
  expect(read).toHaveBeenCalledTimes(3);
  expect(send.mock.lastCall[1].headers.Authorization).toBe("Bearer c");
});
test("read outage permits only a valid, unrejected local token", async () => {
  jest.useFakeTimers();
  const tokenCache = storage().adapter();
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("unexpected"))
    .mockResolvedValueOnce(token("a"))
    .mockResolvedValueOnce(Response.json({ data: { id: 1 } }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  const sdk = await new Airalo({
    ...config,
    client_id: "fallback",
    tokenCache,
  }).initialize();
  jest.advanceTimersByTime(30000);
  const read = jest
    .spyOn(tokenCache, "read")
    .mockRejectedValue(new Error("offline"));
  await sdk.getOrder(1);
  await expect(sdk.getOrder(1)).rejects.toMatchObject({ statusCode: 401 });
  await expect(sdk.order("pkg", 1)).rejects.toMatchObject({
    code: "AUTH_CACHE",
    phase: "authentication",
    businessRequestDispatched: false,
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(3);
});
test.each([true, false])(
  "maintenance during refresh propagates to all waiters without cooldown (shared %s)",
  async (shared) => {
    jest.useFakeTimers();
    const db = storage();
    let maintenance = false;
    const stop = Object.assign(new Error("paused"), {
      code: "MAINTENANCE_DISPATCH_STOPPED",
    });
    const options = {
      ...config,
      client_id: "guard" + shared,
      tokenCache: shared ? db.adapter() : undefined,
      beforeRequest() {
        if (maintenance) throw stop;
      },
    };
    const send = jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new Error("unexpected"))
      .mockResolvedValueOnce(token("a", 10))
      .mockResolvedValueOnce(token("b"));
    const start = () => new Airalo(options).initialize();
    await start();
    const prior = [...db.rows.values()];
    jest.advanceTimersByTime(9100);
    maintenance = true;
    const results = await Promise.allSettled([start(), start()]);
    for (const result of results) expect(result.reason).toBe(stop);
    expect(stop.retryAt).toBeUndefined();
    expect([...db.rows.values()]).toEqual(prior);
    maintenance = false;
    expect((await start()).token).toBe("b");
    expect(send).toHaveBeenCalledTimes(2);
  },
);
test("OAuth rejection identifies an unsent purchase", async () => {
  jest.useFakeTimers();
  const send = jest
    .spyOn(global, "fetch")
    .mockRejectedValue(new Error("unexpected"))
    .mockResolvedValueOnce(token("a", 5))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  const sdk = await new Airalo({
    ...config,
    client_id: "unsent",
    tokenCache: storage().adapter(),
  }).initialize();
  jest.advanceTimersByTime(5100);
  await expect(sdk.order("pkg", 1)).rejects.toMatchObject({
    phase: "authentication",
    businessRequestDispatched: false,
    code: "AUTH_REJECTED",
    statusCode: 401,
  });
  expect(send.mock.calls.every(([url]) => url.endsWith("/token"))).toBe(true);
});

test("cancelled adapter read preserves the original abort and permits immediate retry", async () => {
  const tokenCache = storage().adapter();
  const stopped = Object.assign(new Error("cancelled"), { name: "AbortError" });
  jest.spyOn(tokenCache, "read").mockRejectedValueOnce(stopped);
  const send = jest.spyOn(global, "fetch").mockResolvedValueOnce(token("ok"));
  const sdk = new Airalo({ ...config, client_id: "abort", tokenCache });
  await expect(sdk.initialize()).rejects.toBe(stopped);
  await sdk.initialize();
  expect(send).toHaveBeenCalledTimes(1);
});

test.each([20, 2])(
  "OAuth I/O ends after %i seconds even with a 300 second catalog timeout",
  async (seconds) => {
    jest.useFakeTimers();
    const db = storage();
    const send = jest.spyOn(global, "fetch").mockImplementation(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 31000);
      });
      return token("late");
    });
    const options = {
      ...config,
      client_id: "deadline" + seconds,
      tokenCache: db.adapter(),
      timeoutSeconds: 300,
    };
    if (seconds !== 20) options.tokenTimeoutSeconds = seconds;
    const result = expect(
      new Airalo(options).initialize(),
    ).rejects.toMatchObject({
      code: "ETIMEDOUT",
      businessRequestDispatched: false,
    });
    await jest.advanceTimersByTimeAsync(seconds * 1000 - 1);
    const { signal } = send.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await result;
    expect(signal.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(31000);
    expect([...db.rows.values()]).toEqual([{ retryAt: expect.any(Number) }]);
  },
);

test.each(["adapter", "maintenance"])(
  "%s abort reaches token fetch and prevents a late commit",
  async (mode) => {
    jest.useFakeTimers();
    const db = storage();
    const controller = new AbortController();
    const reason = Object.assign(new Error("paused"), {
      code: "MAINTENANCE_DISPATCH_STOPPED",
    });
    const send = jest.spyOn(global, "fetch").mockImplementation(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 3000);
      });
      return token("late");
    });
    const sdk = new Airalo({
      ...config,
      client_id: mode,
      tokenCache: db.adapter(),
      authSignal: controller.signal,
      tokenCacheTimeoutMs: 500,
    });
    const pending = sdk.initialize();
    const result =
      mode === "adapter"
        ? expect(pending).rejects.toMatchObject({ code: "AUTH_CACHE" })
        : expect(pending).rejects.toBe(reason);
    await jest.advanceTimersByTimeAsync(100);
    const { signal } = send.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    if (mode === "maintenance") controller.abort(reason);
    await jest.advanceTimersByTimeAsync(400);
    await result;
    expect(signal.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(3000);
    expect(db.rows.size).toBe(0);
    expect(sdk.token).toBeUndefined();
  },
);

test("lost lock cancels pending OAuth even before the SDK adapter deadline", async () => {
  jest.useFakeTimers();
  let completed = false;
  const tokenCache = {
    async read() {
      return null;
    },
    update(key, change) {
      return Promise.race([
        change(null).then(() => {
          completed = true;
        }),
        new Promise((resolve, reject) => {
          setTimeout(() => {
            reject(new Error("lost lock"));
          }, 100);
        }),
      ]);
    },
  };
  const send = jest.spyOn(global, "fetch").mockImplementation(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 1000);
    });
    return token("late");
  });
  const result = expect(
    new Airalo({ ...config, client_id: "lost", tokenCache }).initialize(),
  ).rejects.toMatchObject({ code: "AUTH_CACHE" });
  await jest.advanceTimersByTimeAsync(100);
  await result;
  expect(send.mock.calls[0][1].signal.aborted).toBe(true);
  await jest.advanceTimersByTimeAsync(1000);
  expect(completed).toBe(false);
});
