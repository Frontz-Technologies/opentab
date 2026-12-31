// Maps Better Auth client errors to translated messages for the auth pages.
// Messages stay neutral: none reveals whether an account exists.

type AuthErrorKey =
  | "rateLimited"
  | "rateLimitedNoWait"
  | "invalidCredentials"
  | "invalidEmail"
  | "passwordTooShort"
  | "passwordTooLong"
  | "resetFailed"
  | "signUpFailed"
  | "companyRequired"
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

// 'User already exists' maps to the general sign-up message so the page does
// not reveal that an email is taken.
const CODE_TO_KEY: Record<string, AuthErrorKey> = {
  INVALID_EMAIL_OR_PASSWORD: "invalidCredentials",
  INVALID_EMAIL: "invalidEmail",
  PASSWORD_TOO_SHORT: "passwordTooShort",
  PASSWORD_TOO_LONG: "passwordTooLong",
  INVALID_TOKEN: "resetFailed",
  TOKEN_EXPIRED: "resetFailed",
  USER_ALREADY_EXISTS: "signUpFailed",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "signUpFailed",
  COMPANY_REQUIRED: "companyRequired",
};

function parseWaitSeconds(header: string | null): number | undefined {
  if (!header || !/^\d+$/.test(header.trim())) return undefined;
  const seconds = Number(header);
  return seconds >= 1 && seconds <= MAX_WAIT_SECONDS ? seconds : undefined;
}

/**
 * Returns fetchOptions plus seconds() for the 429 wait time. Better Auth sends
 * it in the x-retry-after header, not on the error object.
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
