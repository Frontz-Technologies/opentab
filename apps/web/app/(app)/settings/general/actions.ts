"use server";

import { cookies } from "next/headers";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { upsertUserPreferences } from "@/lib/actions/user-preferences";
import { revalidatePath } from "next/cache";

export async function updateGeneralSettings(formData: FormData) {
  if (!(await authorize("self.manage"))) {
    return { success: false as const, error: FORBIDDEN };
  }
  const locale = formData.get("locale") as string;

  const saved = await upsertUserPreferences({
    locale,
    dateFormat: formData.get("dateFormat") as string,
    numberFormat: formData.get("numberFormat") as string,
    notifyInvoicePaid: formData.get("notifyInvoicePaid") === "on",
    notifyExpenseApproved: formData.get("notifyExpenseApproved") === "on",
  });
  if (!saved.success) return saved;

  // Set locale cookie for next-intl to read
  const cookieStore = await cookies();
  cookieStore.set("locale", locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });

  revalidatePath("/");
  return { success: true as const };
}
