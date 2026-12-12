/** Resolves on SIGTERM or SIGINT, and keeps the process alive until then. */
export const untilStopped = (): Promise<void> => {
  // An empty event loop would exit; keep it busy so sleeping/pending tasks keep running.
  const keepAlive = setInterval(() => {}, 1 << 30);
  return new Promise<void>((done) => {
    process.once("SIGTERM", done);
    process.once("SIGINT", done);
  }).finally(() => clearInterval(keepAlive));
};
