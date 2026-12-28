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

const windows = new Map();

// Check all applicable windows together so a delayed ICCID doesn't reserve
// client capacity before it is eligible to send a request.
async function waitForCapacity(clientId, path) {
  const limits = [];
  const second = 1000;
  const minute = 60 * second;
  const [resource, id, action] = path.split("/");
  if (resource === ENDPOINTS.TOKEN) limits.push(["token", TOKEN_LIMIT, minute]);
  if (resource === ENDPOINTS.SIMS && action === ENDPOINTS.SIMS_USAGE) {
    limits.push(
      ["usage", USAGE_PER_SECOND, second],
      [path, USAGE_PER_MINUTE, minute],
    );
  }
  if (resource === ENDPOINTS.SIMS && action === ENDPOINTS.SIMS_PACKAGES)
    limits.push([path, SIM_HISTORY_PER_MINUTE, minute]);
  if (resource === ENDPOINTS.PACKAGES) {
    if (action === ENDPOINTS.PRODUCT_INFORMATION)
      limits.push([path, PIB_PER_MINUTE, minute]);
    if (!id) limits.push(["catalog", CATALOG_PER_MINUTE, minute]);
    limits.push([action || "catalogPages", SANDBOX_PER_SECOND, second]);
  }
  if (!limits.length) return;
  while (true) {
    const now = Date.now();
    let wait = 0;
    const buckets = limits.map(([name, count, period]) => {
      const key = clientId + ":" + name;
      const times = windows.get(key) ?? [];
      while (times.length && times[0] + period <= now) times.shift();
      if (times.length >= count) wait = Math.max(wait, times[0] + period - now);
      return { key, times, period };
    });
    if (wait) {
      await new Promise((resolve) => {
        setTimeout(resolve, wait);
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
    return;
  }
}

module.exports = waitForCapacity;
