const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,255}$/;

/** An idempotency key: 1 to 255 characters of letters, digits and . _ : - */
export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}
