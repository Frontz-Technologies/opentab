import { vi } from "vitest";

/**
 * `@/lib/storage` with uploads kept off the disk: `onPut` sees each one, and may
 * throw to stand for a storage failure.
 */
export async function memoryStorage(
  importOriginal: () => Promise<unknown>,
  onPut: (key: string, bytes: Buffer) => unknown = () => undefined,
) {
  return {
    ...((await importOriginal()) as typeof import("@/lib/storage")),
    putObject: vi.fn(async (key: string, bytes: Buffer) => {
      await onPut(key, bytes);
    }),
  };
}
