export async function getCachedOrCompute<T>(
  _key: string,
  compute: () => Promise<T>,
): Promise<T> {
  // No REDIS_URL configured, so reports compute on every call.
  return compute();
}
