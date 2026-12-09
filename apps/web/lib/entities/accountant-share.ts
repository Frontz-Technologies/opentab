import { z } from "zod";
import {
  DEFAULT_DOWNLOADS,
  MAX_DOWNLOADS,
  MIN_DOWNLOADS,
  SHARE_EXPIRY_DAYS,
} from "@/lib/accountant-package";

export const accountantPackageIdSchema = z.string().uuid();

export const createAccountantShareSchema = z.object({
  packageId: accountantPackageIdSchema,
  expiryDays: z
    .number()
    .refine((n) => (SHARE_EXPIRY_DAYS as readonly number[]).includes(n)),
  maxDownloads: z
    .number()
    .int()
    .min(MIN_DOWNLOADS)
    .max(MAX_DOWNLOADS)
    .default(DEFAULT_DOWNLOADS),
});

// One address only: a comma, semicolon, space or control character could add
// a second recipient or a mail header.
const recipientSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email()
  .refine((v) => !/[\s,;<>\u0000-\u001F\u007F]/.test(v));

export const emailAccountantShareSchema = z.object({
  packageId: accountantPackageIdSchema,
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  recipient: recipientSchema,
  confirmed: z.literal(true),
});
