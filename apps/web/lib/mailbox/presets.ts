/** Which kind of secret the provider expects in the password field. */
export type MailboxCredential =
  | "app_password"
  | "bridge_password"
  | "account_password";

/** A shortcut for the connection fields. "custom" is always available. */
export interface MailboxPreset {
  id: string;
  /** Default host, or null when the user must type one. */
  host: string | null;
  port: number;
  security: "tls" | "starttls";
  credential: MailboxCredential;
  /** True when the server is on a private address (needs the deployment opt-in). */
  needsPrivateHosts: boolean;
  /** i18n key of the help text. */
  helpKey: string;
}

function preset(p: Omit<MailboxPreset, "helpKey">): MailboxPreset {
  return { ...p, helpKey: `settings.mailbox.presets.${p.id}` };
}

/** Provider shortcuts. Hosts are common defaults, confirmed by "Test connection". */
export const MAILBOX_PRESETS: readonly MailboxPreset[] = [
  preset({
    id: "gmail",
    host: "imap.gmail.com",
    port: 993,
    security: "tls",
    credential: "app_password",
    needsPrivateHosts: false,
  }),
  preset({
    id: "fastmail",
    host: "imap.fastmail.com",
    port: 993,
    security: "tls",
    credential: "app_password",
    needsPrivateHosts: false,
  }),
  preset({
    id: "icloud",
    host: "imap.mail.me.com",
    port: 993,
    security: "tls",
    credential: "app_password",
    needsPrivateHosts: false,
  }),
  preset({
    id: "yahoo",
    host: "imap.mail.yahoo.com",
    port: 993,
    security: "tls",
    credential: "app_password",
    needsPrivateHosts: false,
  }),
  preset({
    id: "proton-bridge",
    host: "127.0.0.1",
    port: 1143,
    security: "starttls",
    credential: "bridge_password",
    needsPrivateHosts: true,
  }),
  preset({
    id: "self-hosted",
    host: null,
    port: 993,
    security: "tls",
    credential: "account_password",
    needsPrivateHosts: true,
  }),
  preset({
    id: "custom",
    host: null,
    port: 993,
    security: "tls",
    credential: "account_password",
    needsPrivateHosts: false,
  }),
];
