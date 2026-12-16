/**
 * Email module. Sends mail through the configured SMTP server.
 *
 * @example
 *   import { isEmailConfigured, sendEmail } from "@/lib/email";
 *
 *   if (isEmailConfigured()) await sendEmail({ to, subject, text });
 */
export { isEmailConfigured, sendEmail } from "./transport";
