export function applyAccess(
  run: (sql: string) => Promise<Record<string, any>[]>,
  options: { warn: (message: string) => void; backupLogin?: string | null },
): Promise<void>;
export function unreadableRelations(
  run: (sql: string) => Promise<Record<string, any>[]>,
): Promise<
  {
    name: string;
    schema: string;
    owner: string;
    schema_owner: string;
    usage: boolean;
  }[]
>;
