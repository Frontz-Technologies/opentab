// Turns Better Auth client errors into translated messages for the auth
// pages. The server text is English only, so pages show a message picked by
// status and code instead. Messages stay neutral: none of them says whether
// an account exists.

export type AuthErrorKey =
  | "rateLimited"
  | "rateLimitedNoWait"
  | "invalidCredentials"
  | "invalidEmail"
  | "passwordTooShort"
  | "passwordTooLong"
  | "resetFailed"
  | "signUpFailed"
  | "somethingWentWrong";

type AuthTranslate = (
  key: AuthErrorKey,
  values?: { seconds: number },
) => string;

interface AuthErrorLike {
  status?: number;
  code?: string;
}

const MAX_WAIT_SECONDS = 3600;

// Codes a user can get from the login, register and reset pages. "User
// already exists" maps to the general sign-up message so the page does not
// reveal that an email is taken.
const CODE_TO_KEY: Record<string, AuthErrorKey> = {
  INVALID_EMAIL_OR_PASSWORD: "invalidCredentials",
  INVALID_EMAIL: "invalidEmail",
  PASSWORD_TOO_SHORT: "passwordTooShort",
  PASSWORD_TOO_LONG: "passwordTooLong",
  INVALID_TOKEN: "resetFailed",
  TOKEN_EXPIRED: "resetFailed",
  USER_ALREADY_EXISTS: "signUpFailed",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "signUpFailed",
};

function parseWaitSeconds(header: string | null): number | undefined {
  if (!header || !/^\d+$/.test(header.trim())) return undefined;
  const seconds = Number(header);
  return seconds >= 1 && seconds <= MAX_WAIT_SECONDS ? seconds : undefined;
}

/**
 * Pass `fetchOptions` in the auth client call, then read `seconds()` after an
 * error. Better Auth sends the wait time in the `x-retry-after` header of a
 * 429, and the error object does not carry it.
 */
export function trackRetryAfter() {
  let seconds: number | undefined;
  return {
    fetchOptions: {
      onError: (context: { response: Response }) => {
        seconds = parseWaitSeconds(
          context.response.headers.get("x-retry-after"),
        );
      },
    },
    seconds: () => seconds,
  };
}

export function authErrorMessage(
  t: AuthTranslate,
  error: AuthErrorLike,
  retryAfterSeconds?: number,
): string {
  if (error.status === 429) {
    return retryAfterSeconds
      ? t("rateLimited", { seconds: retryAfterSeconds })
      : t("rateLimitedNoWait");
  }
  return t((error.code && CODE_TO_KEY[error.code]) || "somethingWentWrong");
}
