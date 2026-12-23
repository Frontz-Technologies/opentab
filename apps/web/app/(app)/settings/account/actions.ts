"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { authorize, FORBIDDEN, authorizeSession } from "@/lib/permissions";
import { auth } from "@/lib/auth-server";
import { resetDemoOrg } from "@/lib/demo/ensure";
import { isDemoModeEnabled } from "@/lib/demo/ensure";

export async function updateProfile(formData: FormData) {
  if (!(await authorize("self.manage"))) {
    return { success: false as const, error: FORBIDDEN };
  }

  const name = formData.get("name") as string;
  if (!name?.trim()) throw new Error("Name is required");

  await auth.api.updateUser({
    headers: await headers(),
    body: { name: name.trim() },
  });

  revalidatePath("/settings/account");
  return { success: true as const };
}

// Resets the org's business data to the demo baseline. Requires
// DEMO_SAMPLE_DATA_ENABLED=true, org owner, and the demo-org flag, so route
// manipulation cannot wipe a real org.
export async function resetDemoAction() {
  const session = await authorizeSession("account.manage");
  if (!session) return { success: false, error: FORBIDDEN };
  if (!isDemoModeEnabled()) {
    return { success: false, error: "Demo mode is not enabled." };
  }
  if (!session.org.isDemo) {
    return { success: false, error: "This is not a demo organisation." };
  }
  await resetDemoOrg(session.org.id, session.user.id);
  revalidatePath("/dashboard");
  revalidatePath("/contacts");
  revalidatePath("/products");
  revalidatePath("/invoices");
  revalidatePath("/expenses");
  revalidatePath("/reports");
  revalidatePath("/settings/account");
  return { success: true };
}
