/**
 * Trusted live clock for the matches sidecar routes.
 *
 * Production always reads the wall clock. The offline harness installs
 * `globalThis.__SITES_MATCHES_TEST_CLOCK__` inside its own process (the same
 * seam style as the D1 test database) so the sidecar and the Sites routes can
 * share a fake clock for day-boundary tests. A request can never set this
 * value, so it is not a caller-supplied clock.
 */
type TestClock = () => Date;

export function liveMatchesNow(): Date {
  const injected = (globalThis as {
    __SITES_MATCHES_TEST_CLOCK__?: unknown;
  }).__SITES_MATCHES_TEST_CLOCK__;
  return typeof injected === "function" ? (injected as TestClock)() : new Date();
}

export function liveMatchesNowIso(): string {
  return liveMatchesNow().toISOString();
}
