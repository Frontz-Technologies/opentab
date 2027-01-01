// Throttles "Test Connection" to protect remote endpoints from quota and
// fingerprinting abuse; returns null when allowed, else a user-facing message.

const TEST_CONNECTION_THROTTLE_MS = 15_000;

/** Seconds left before another test is allowed, or null when it is allowed. */
export function testConnectionWaitSeconds(
  lastValidatedAt: Date | null,
): number | null {
  if (!lastValidatedAt) return null;
  const elapsed = Date.now() - lastValidatedAt.getTime();
  if (elapsed >= TEST_CONNECTION_THROTTLE_MS) return null;
  return Math.ceil((TEST_CONNECTION_THROTTLE_MS - elapsed) / 1000);
}

export function throttleTestConnection(
  lastValidatedAt: Date | null,
): string | null {
  const waitSec = testConnectionWaitSeconds(lastValidatedAt);
  return waitSec === null
    ? null
    : `Please wait ${waitSec}s before testing again`;
}
