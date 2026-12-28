const Airalo = require("./Airalo");
const AiraloException = require("./exceptions/AiraloException");

class AiraloStatic {
  static async init(config) {
    // Fail closed while switching accounts, even if initialization fails.
    this.instance = null;
    const generation = Symbol();
    this.generation = generation;
    const client = await new Airalo(config).initialize();
    if (generation !== this.generation)
      throw new AiraloException("Airalo initialization superseded");
    this.instance = client;
  }
}

for (const name of Object.getOwnPropertyNames(Airalo.prototype)) {
  if (
    ["constructor", "initialize", "initResources"].includes(name) ||
    name.startsWith("_")
  )
    continue;
  AiraloStatic[name] = async (...args) => {
    const { instance } = AiraloStatic;
    if (!instance)
      throw new AiraloException(
        "Airalo SDK is not initialized, please call static method init() first",
      );
    return instance[name](...args);
  };
}

module.exports = AiraloStatic;
