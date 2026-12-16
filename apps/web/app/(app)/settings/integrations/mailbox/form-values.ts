/** What the browser may know about the saved account. Never the password. */
export interface SavedMailbox {
  preset: string;
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string;
  folder: string;
  maxAgeDays: number;
  enabled: boolean;
}

export interface PresetOption {
  id: string;
  host: string | null;
  port: number;
  security: "tls" | "starttls";
}

export interface Values {
  preset: string;
  host: string;
  port: string;
  security: "tls" | "starttls";
  username: string;
  password: string;
  folder: string;
  maxAgeDays: string;
  enabled: boolean;
}

export function initialValues(account: SavedMailbox | null): Values {
  return {
    preset: account?.preset ?? "gmail",
    host: account?.host ?? "imap.gmail.com",
    port: String(account?.port ?? 993),
    security: account?.security ?? "tls",
    username: account?.username ?? "",
    password: "",
    folder: account?.folder ?? "INBOX",
    maxAgeDays: String(account?.maxAgeDays ?? 60),
    enabled: account?.enabled ?? true,
  };
}

/** The user typed a different server, port, security or user name. */
export function destinationChanged(
  account: SavedMailbox | null,
  v: Values,
): boolean {
  return (
    account !== null &&
    (account.host !== v.host.trim().toLowerCase() ||
      account.port !== Number(v.port) ||
      account.security !== v.security ||
      account.username !== v.username.trim())
  );
}
