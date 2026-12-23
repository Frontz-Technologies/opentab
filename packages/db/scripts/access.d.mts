export function applyAccess(
  run: (sql: string) => Promise<Record<string, any>[]>,
  options: { warn: (message: string) => void },
): Promise<void>;
