const fs = require("fs").promises;
const path = require("path");
const crypto = require("crypto");
const SDK_CONSTANTS = require("../constants/SdkConstants");

const pending = new Map();
function cacheable(result) {
  if (!result || result.error || result.errors || result.success === false)
    return false;
  const data = Object.hasOwn(result, "data") ? result.data : result;
  return (
    Boolean(data) && (typeof data !== "object" || Object.keys(data).length > 0)
  );
}
class Cached {
  static CACHE_KEY = SDK_CONSTANTS.CACHE.KEY;
  static TTL = SDK_CONSTANTS.CACHE.TTL;
  static cachePath = path.join(require("os").tmpdir(), "airalo-sdk-cache");
  static customCachePath = null;

  static setCachePath(path) {
    if (path) {
      this.customCachePath = path;
    }
  }

  static getCachePath() {
    // Priority: 1. Custom path set via setCachePath, 2. ENV variable, 3. Default
    return (
      this.customCachePath ||
      process.env.AIRALO_SDK_CACHE_PATH ||
      this.cachePath
    );
  }

  static async get(work, cacheName, ttl = 3600, options = {}) {
    const { signal, bypassCache } = options;
    signal?.throwIfAborted();
    const file = path.join(this.getCachePath(), this.getID(cacheName));
    let flight = pending.get(file);
    if (!flight) {
      flight = {
        waiters: 0,
        controller: signal ? new AbortController() : null,
        bypassCache,
      };
      pending.set(file, flight);
      flight.call = this.load(file, work, ttl, flight).finally(() => {
        if (pending.get(file) === flight) pending.delete(file);
      });
    }
    if (bypassCache) flight.bypassCache = true;
    flight.waiters++;
    if (!signal) return flight.call;
    // Detach one cancelled reader without cancelling another reader's GET.
    let cancel;
    try {
      const stopped = new Promise((resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
      });
      return await Promise.race([flight.call, stopped]);
    } finally {
      signal.removeEventListener("abort", cancel);
      if (
        --flight.waiters === 0 &&
        signal.aborted &&
        pending.get(file) === flight
      ) {
        pending.delete(file);
        flight.controller?.abort(signal.reason);
      }
    }
  }

  static async load(file, work, ttl, flight) {
    if (!flight.bypassCache)
      try {
        const { data, expiresAt } = JSON.parse(await fs.readFile(file, "utf8"));
        if (!flight.bypassCache && expiresAt > Date.now() && cacheable(data))
          return data;
      } catch {
        // Missing or unreadable cache entries are misses.
      }

    const signal = flight.controller?.signal;
    signal?.throwIfAborted();
    const result =
      typeof work === "function"
        ? await (signal ? work(signal) : work())
        : work;
    signal?.throwIfAborted();
    if (cacheable(result)) {
      try {
        await this.init();
        await fs.writeFile(
          file,
          JSON.stringify({
            data: result,
            expiresAt: Date.now() + (ttl || this.TTL) * 1000,
          }),
          { mode: 0o600 },
        );
      } catch {
        // A failed cache write must never repeat the API call.
      }
    }
    return result;
  }

  static async clearCache() {
    try {
      await this.init();
      const files = await fs.readdir(this.getCachePath());

      await Promise.all(
        files
          .filter((file) => file.startsWith(this.CACHE_KEY))
          .map((file) => fs.unlink(path.join(this.getCachePath(), file))),
      );
    } catch (error) {
      console.error("Failed to clear cache:", error);
    }
  }

  static async init() {
    await fs.mkdir(this.getCachePath(), { recursive: true, mode: 0o700 });
  }

  static getID(key) {
    return this.CACHE_KEY + crypto.createHash("md5").update(key).digest("hex");
  }
}

module.exports = Cached;
