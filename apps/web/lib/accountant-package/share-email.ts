export type ShareLocale = "en" | "el" | "es";

/** Control characters and line separators become spaces; the result is cut to `max`. */
export function sanitizeHeaderText(s: string, max: number): string {
  return s
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface Templates {
  subject: (company: string, period: string) => string;
  intro: (company: string, period: string) => string;
  validUntil: (date: string) => string;
  passwordNote: string;
}

const TEMPLATES: Record<ShareLocale, Templates> = {
  en: {
    subject: (c, p) => `Documents shared by ${c} for ${p}`,
    intro: (c, p) => `${c} shared the documents for ${p} with you.`,
    validUntil: (d) => `The link works until ${d}.`,
    passwordNote: "The password was sent to you separately.",
  },
  el: {
    subject: (c, p) => `Έγγραφα από ${c} για ${p}`,
    intro: (c, p) => `Η εταιρεία ${c} μοιράστηκε μαζί σας τα έγγραφα για ${p}.`,
    validUntil: (d) => `Ο σύνδεσμος ισχύει έως ${d}.`,
    passwordNote: "Ο κωδικός σας στάλθηκε ξεχωριστά.",
  },
  es: {
    subject: (c, p) => `Documentos compartidos por ${c} para ${p}`,
    intro: (c, p) => `${c} ha compartido con usted los documentos de ${p}.`,
    validUntil: (d) => `El enlace funciona hasta el ${d}.`,
    passwordNote: "La contraseña se le envió por separado.",
  },
};

/**
 * The email that carries the link. It takes no password: the password goes
 * by another route. Company and period reach the subject only after control
 * characters are removed, and reach the HTML only escaped.
 */
export function buildShareEmail(input: {
  company: string;
  period: string;
  link: string;
  expiresAt: Date;
  locale: ShareLocale;
}): { subject: string; text: string; html: string } {
  const t = TEMPLATES[input.locale];
  const company = sanitizeHeaderText(input.company, 80);
  const date = input.expiresAt.toISOString().slice(0, 10);
  const intro = t.intro(company, input.period);
  const valid = t.validUntil(date);

  return {
    subject: sanitizeHeaderText(t.subject(company, input.period), 120),
    text: [intro, input.link, valid, t.passwordNote].join("\n\n"),
    html: [
      `<p>${escapeHtml(intro)}</p>`,
      `<p><a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>`,
      `<p>${escapeHtml(valid)}</p>`,
      `<p>${escapeHtml(t.passwordNote)}</p>`,
    ].join("\n"),
  };
}
