import { createAuthClient } from "better-auth/react";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

// The browser always talks to the origin it was loaded from, so one image
// works behind any APP_URL without rebuilding.
const baseURL =
  typeof window !== "undefined" ? window.location.origin : undefined;

export const authClient = createAuthClient({
  baseURL,
  // Carries an outside app's signed authorize request through sign-in and
  // consent. Does nothing unless the page address holds one.
  plugins: [oauthProviderClient()],
});

export const { signIn, signUp, signOut, useSession } = authClient;
