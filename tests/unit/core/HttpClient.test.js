const http = require("node:http");
const Config = require("../../../src/core/Config");
const Cached = require("../../../src/helpers/Cached");
const config = new Config({ client_id: "id", client_secret: "secret" });
const { once } = require("node:events");
const HttpClient = require("../../../src/core/HttpClient");

test("a stalled refund times out and closes without resubmission", async () => {
  const received = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => received.push([req.method, req.url]));
    // End a broken client's wait with a socket reset instead of hanging Jest.
    res.setTimeout(1500, () => res.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const client = new HttpClient(config).setTimeout(0.2);
    const url = `http://127.0.0.1:${server.address().port}/v2/refund`;
    await expect(client.post(url, { iccids: ["001"] })).rejects.toMatchObject({
      code: "ETIMEDOUT",
    });
    expect(received).toEqual([["POST", "/v2/refund"]]);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("a rejected POST is sent once and error details stay private", async () => {
  const send = jest
    .spyOn(global, "fetch")
    .mockResolvedValue(
      new Response(
        JSON.stringify({ meta: { code: "denied" }, message: "private" }),
        { status: 417 },
      ),
    );
  try {
    const client = new HttpClient(config);
    await expect(client.post("https://example.test")).rejects.toMatchObject({
      statusCode: 417,
      providerCode: "denied",
      message: "Airalo rejected the request",
    });
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    send.mockRestore();
  }
});

test("a dispatch veto survives a cache miss without a second attempt", async () => {
  const beforeRequest = jest.fn(() => {
    throw new Error("stopped");
  });
  const checkReady = jest.fn(async () => {});
  const client = new HttpClient(
    new Config({
      client_id: "id",
      client_secret: "secret",
      checkReady,
      beforeRequest,
    }),
  );
  await expect(
    Cached.get(() => client.get("https://example.test"), "dispatch-veto"),
  ).rejects.toThrow("stopped");
  expect(checkReady).toHaveBeenCalledTimes(1);
  expect(beforeRequest).toHaveBeenCalledTimes(1);
});
