import { z } from "zod";

// Same values as the share limits in lib/accountant-package/share-manage.ts
// (a test compares them). Not imported from there: that module imports the
// entities index, and a cycle would leave these constants undefined.
const EXPIRY_DAYS = [1, 7, 14, 30] as const;
const MIN_DOWNLOADS = 1;
const MAX_DOWNLOADS = 20;
const DEFAULT_DOWNLOADS = 5;

export const ACCOUNTANT_SHARE_LIMITS = {
  expiryDays: EXPIRY_DAYS,
  minDownloads: MIN_DOWNLOADS,
  maxDownloads: MAX_DOWNLOADS,
  defaultDownloads: DEFAULT_DOWNLOADS,
} as const;

export const accountantPackageIdSchema = z.string().uuid();

export const createAccountantShareSchema = z.object({
  packageId: accountantPackageIdSchema,
  expiryDays: z
    .number()
    .refine((n) => (EXPIRY_DAYS as readonly number[]).includes(n)),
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
