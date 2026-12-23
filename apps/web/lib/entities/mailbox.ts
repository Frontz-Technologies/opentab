import { z } from "zod";
import { numberInput } from "./number-input";

// Control characters, especially line breaks, in a login, password or folder
// name are IMAP command injection attempts.
const NO_CONTROL = /^[^\x00-\x1f\x7f]*$/;

// Shape only. Network rules (port policy, address ranges) live in `lib/mailbox`.
const hostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(
    /^(\[[0-9a-f:.]+\]|[0-9a-f:.]*:[0-9a-f:.]*|[a-z0-9]([a-z0-9.-]*[a-z0-9])?)$/,
  )
  .refine((v) => !v.includes(".."));

export const saveMailboxSchema = z.strictObject({
  preset: z.enum([
    "gmail",
    "fastmail",
    "icloud",
    "yahoo",
    "proton-bridge",
    "self-hosted",
    "custom",
  ]),
  host: hostSchema,
  port: numberInput({ int: true, min: 1, max: 65535 }),
  security: z.enum(["tls", "starttls"]),
  username: z.string().trim().min(1).max(255).regex(NO_CONTROL),
  // Not trimmed. Empty means "keep the stored password".
  password: z.string().max(1000).regex(NO_CONTROL).optional().default(""),
  folder: z.string().trim().min(1).max(255).regex(NO_CONTROL).default("INBOX"),
  enabled: z.boolean().default(true),
  maxAgeDays: numberInput({ int: true, min: 1, max: 365 }).default(60),
});

export const testMailboxSchema = z.strictObject({
  host: saveMailboxSchema.shape.host,
  port: saveMailboxSchema.shape.port,
  security: saveMailboxSchema.shape.security,
  username: saveMailboxSchema.shape.username,
  password: saveMailboxSchema.shape.password,
});

export type SaveMailboxInput = z.input<typeof saveMailboxSchema>;
export type SaveMailboxData = z.output<typeof saveMailboxSchema>;
export type TestMailboxInput = z.input<typeof testMailboxSchema>;
export type TestMailboxData = z.output<typeof testMailboxSchema>;
