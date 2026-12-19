// Throttles "Test Connection" to protect remote endpoints from quota and
// fingerprinting abuse; returns null when allowed, else a user-facing message.

const TEST_CONNECTION_THROTTLE_MS = 15_000;

export function throttleTestConnection(
  lastValidatedAt: Date | null,
): string | null {
  if (!lastValidatedAt) return null;
  const elapsed = Date.now() - lastValidatedAt.getTime();
  if (elapsed >= TEST_CONNECTION_THROTTLE_MS) return null;
  const waitSec = Math.ceil((TEST_CONNECTION_THROTTLE_MS - elapsed) / 1000);
  return `Please wait ${waitSec}s before testing again`;
}
