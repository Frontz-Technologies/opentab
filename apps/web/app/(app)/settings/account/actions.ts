"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getSession } from "@/lib/session";
import { authorize, FORBIDDEN, ForbiddenError } from "@/lib/permissions";
import { auth } from "@/lib/auth-server";
import { resetDemoOrg } from "@/lib/demo/ensure";
import { isDemoModeEnabled } from "@/lib/demo/ensure";

export async function updateProfile(formData: FormData) {
  if (!(await authorize("self.manage"))) throw new ForbiddenError();

  const name = formData.get("name") as string;
  if (!name?.trim()) throw new Error("Name is required");

  await auth.api.updateUser({
    headers: await headers(),
    body: { name: name.trim() },
  });

  revalidatePath("/settings/account");
  return { success: true };
}

// Resets the org's business data to the demo baseline. Requires
// DEMO_SAMPLE_DATA_ENABLED=true, org owner, and the demo-org flag, so route
// manipulation cannot wipe a real org.
export async function resetDemoAction() {
  const principal = await authorize("account.manage");
  if (!principal) return { success: false, error: FORBIDDEN };
  if (!isDemoModeEnabled()) {
    return { success: false, error: "Demo mode is not enabled." };
  }
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (!session.org.isDemo) {
    return { success: false, error: "This is not a demo organisation." };
  }
  await resetDemoOrg(principal.orgId);
  revalidatePath("/dashboard");
  revalidatePath("/contacts");
  revalidatePath("/products");
  revalidatePath("/invoices");
  revalidatePath("/expenses");
  revalidatePath("/reports");
  revalidatePath("/settings/account");
  return { success: true };
}
