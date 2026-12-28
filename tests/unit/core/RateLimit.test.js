const waitForCapacity = require("../../../src/core/RateLimit");
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("usage across ICCIDs shares one client window", async () => {
  const sent = jest.fn();
  const calls = Array.from({ length: 6 }, (_, i) =>
    waitForCapacity("client", "sims/" + i + "/usage").then(sent),
  );
  await jest.advanceTimersByTimeAsync(999);
  expect(sent).toHaveBeenCalledTimes(5);
  await waitForCapacity("other", "sims/5/usage");
  await jest.advanceTimersByTimeAsync(1);
  await Promise.all(calls);
  expect(sent).toHaveBeenCalledTimes(6);
});

test("a fourth token request waits for the minute boundary", async () => {
  const sent = jest.fn();
  const calls = Array.from({ length: 4 }, () =>
    waitForCapacity("account", "token").then(sent),
  );
  await jest.advanceTimersByTimeAsync(59999);
  expect(sent).toHaveBeenCalledTimes(3);
  await jest.advanceTimersByTimeAsync(1);
  await Promise.all(calls);
  expect(sent).toHaveBeenCalledTimes(4);
});
