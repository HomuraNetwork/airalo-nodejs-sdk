const fs = require("fs").promises;
const path = require("path");
const crypto = require("crypto");
const SDK_CONSTANTS = require("../constants/SdkConstants");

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

  static async get(work, cacheName, ttl = 3600) {
    const file = path.join(this.getCachePath(), this.getID(cacheName));
    try {
      const { data, expiresAt } = JSON.parse(await fs.readFile(file, "utf8"));
      if (expiresAt > Date.now()) return data;
    } catch {
      // Missing or unreadable cache entries are misses.
    }

    const result = typeof work === "function" ? await work() : work;
    if (result) {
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
