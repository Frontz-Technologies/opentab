"use client";

import { useTranslations } from "next-intl";
import type { Contact } from "@opentab/db/schema";
import { SectionHeading } from "@/components/forms/form-field";

interface ContactNotesSectionProps {
  contact?: Contact;
}

export function ContactNotesSection({ contact }: ContactNotesSectionProps) {
  const t = useTranslations("contacts");
  return (
    <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
      <SectionHeading>{t("notes")}</SectionHeading>
      <textarea
        name="notes"
        className="w-full bg-surface-container-lowest border-none rounded-xl px-4 py-3 text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:bg-surface-container-high transition-colors min-h-[100px] resize-y"
        placeholder="Internal notes..."
        defaultValue={contact?.notes ?? ""}
      />
    </section>
  );
}
