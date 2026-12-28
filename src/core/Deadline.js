// Node 18.0 lacks AbortSignal.any. Race even transports that ignore abort.
function deadline(parent, milliseconds) {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const { signal } = controller;
  let rejectAbort;
  const aborted = new Promise((resolve, reject) => {
    rejectAbort = reject;
  });
  const abort = (reason) => {
    controller.abort(reason);
    rejectAbort(signal.reason);
  };
  const cancel = () => abort(parent.reason);
  parent?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => abort(), milliseconds);
  return {
    signal,
    run(work) {
      signal.throwIfAborted();
      return Promise.race([aborted, work(signal)]);
    },
    cancel() {
      controller.abort();
    },
    close() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", cancel);
    },
  };
}
module.exports = deadline;
