// Permit the loopback timeout fixture only, even when a spy exhausts its mocks.
const localFetch = global.fetch;
global.fetch = async (url, options) => {
  if (new URL(url).hostname !== "127.0.0.1")
    throw new Error("External fetch disabled in tests");
  return localFetch(url, options);
};
