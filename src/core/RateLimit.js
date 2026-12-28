const { ENDPOINTS } = require("../constants/ApiConstants");
const {
  PIB_PER_MINUTE,
  SIM_HISTORY_PER_MINUTE,
  TOKEN_LIMIT,
  USAGE_PER_SECOND,
  USAGE_PER_MINUTE,
  CATALOG_PER_MINUTE,
  SANDBOX_PER_SECOND,
} = require("../constants/SdkConstants");

const AiraloException = require("../exceptions/AiraloException");
const windows = new Map();

// Check all applicable windows together so a delayed ICCID doesn't reserve
// client capacity before it is eligible to send a request.
async function waitForCapacity(
  clientId,
  path,
  {
    prepare,
    dispatch,
    ready,
    guard,
    valid,
    usage = USAGE_PER_SECOND,
    pib = SANDBOX_PER_SECOND,
  } = {},
) {
  const limits = [];
  const second = 1000;
  const minute = 60 * second;
  const [resource, id, action] = path.split("/");
  if (resource === ENDPOINTS.TOKEN) limits.push(["token", TOKEN_LIMIT, minute]);
  if (resource === ENDPOINTS.SIMS && action === ENDPOINTS.SIMS_USAGE) {
    limits.push(
      ["usage", Math.min(usage, USAGE_PER_SECOND), second],
      [path, USAGE_PER_MINUTE, minute],
    );
  }
  if (resource === ENDPOINTS.SIMS && action === ENDPOINTS.SIMS_PACKAGES)
    limits.push([path, SIM_HISTORY_PER_MINUTE, minute]);
  if (resource === ENDPOINTS.PACKAGES) {
    if (action === ENDPOINTS.PRODUCT_INFORMATION)
      limits.push([path, PIB_PER_MINUTE, minute]);
    if (!id) limits.push(["catalog", CATALOG_PER_MINUTE, minute]);
    limits.push([
      action || "catalogPages",
      action === ENDPOINTS.PRODUCT_INFORMATION ? pib : SANDBOX_PER_SECOND,
      second,
    ]);
  }
  const deadline = Date.now() + 65000;
  let invalid = 0;
  while (true) {
    if (prepare) await prepare();
    if (ready) await ready();
    guard?.();
    const now = Date.now();
    let wait = 0;
    const buckets = limits.map(([name, count, period]) => {
      const key = clientId + ":" + name;
      const times = windows.get(key) ?? [];
      while (times.length && times[0] + period <= now) times.shift();
      if (times.length >= count) wait = Math.max(wait, times[0] + period - now);
      return { key, times, period };
    });
    if (now >= deadline)
      throw Object.assign(new AiraloException("Dispatch deadline exceeded"), {
        code: "RATE_WAIT",
        retryAt: now + wait,
      });
    if (valid && !valid()) {
      if (++invalid > 2)
        throw new AiraloException("No valid token for dispatch");
      continue;
    }
    if (wait) {
      const wake = Math.min(deadline, now + wait);
      while (Date.now() < wake) {
        await new Promise((resolve) => {
          setTimeout(
            resolve,
            Math.min(wake - Date.now(), ready ? 500 : minute),
          );
        });
        if (ready) await ready();
        guard?.();
      }
      if (Date.now() >= deadline)
        throw Object.assign(new AiraloException("Dispatch deadline exceeded"), {
          code: "RATE_WAIT",
          retryAt: now + wait,
        });
      continue;
    }
    for (const { key, times, period } of buckets) {
      windows.set(key, times);
      times.push(now);
      setTimeout(() => {
        if (times.at(-1) === now && windows.get(key) === times)
          windows.delete(key);
      }, period).unref();
    }
    return dispatch?.();
  }
}

module.exports = waitForCapacity;
