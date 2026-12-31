// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

interface Call {
  fetchOptions?: { onError?: (ctx: { response: Response }) => void };
}
type Reply = { error: { status: number; code?: string; message?: string } };

const reply = vi.hoisted(() => ({ current: null as unknown }));
const waitHeader = vi.hoisted(() => ({ current: "7" as string | null }));

// Mimics the Better Auth client: the failed response reaches onError, then
// the call resolves with the error object.
async function failWith(body: Call) {
  const error = (reply.current as Reply).error;
  const headers = new Headers();
  if (error.status === 429 && waitHeader.current !== null) {
    headers.set("x-retry-after", waitHeader.current);
  }
  body.fetchOptions?.onError?.({
    response: new Response("{}", { status: error.status, headers }),
  });
  return reply.current;
}

vi.mock("@/lib/auth-client", () => {
  const call = vi.fn(failWith);
  return {
    signIn: { email: call },
    signUp: { email: call },
    authClient: { resetPassword: call, requestPasswordReset: call },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("token=abc"),
}));
vi.mock("../app/(auth)/login/actions", () => ({
  getDemoCredentialsAction: vi.fn(),
}));

import { LoginForm } from "../app/(auth)/login/login-form";
import { getDemoCredentialsAction } from "../app/(auth)/login/actions";
import { RegisterClient } from "../app/(auth)/register/register-client";
import ForgotPasswordPage from "../app/(auth)/forgot-password/page";
import ResetPasswordPage from "../app/(auth)/reset-password/page";

const limited = {
  error: { status: 429, message: "Too many requests. Please try again later." },
};

type Messages = typeof en;
const locales: Record<string, { messages: Messages; text: string }> = {
  en: { messages: en, text: "Too many attempts. Try again in 7 seconds." },
  el: {
    messages: el as Messages,
    text: "Πολλές προσπάθειες. Δοκιμάστε ξανά σε 7 δευτερόλεπτα.",
  },
  es: {
    messages: es as Messages,
    text: "Demasiados intentos. Inténtelo de nuevo en 7 segundos.",
  },
};

function renderIn(locale: string, ui: React.ReactElement) {
  render(
    <NextIntlClientProvider locale={locale} messages={locales[locale].messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

function type(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function alertText() {
  const alert = await screen.findByRole("alert");
  return alert.textContent ?? "";
}

function fillLogin(locale: string) {
  const t = locales[locale].messages.auth;
  type(t.email, "someone@example.test");
  type(t.password, "wrong-password");
  fireEvent.click(screen.getByRole("button", { name: t.login }));
}

function fillDemo(locale: string) {
  vi.mocked(getDemoCredentialsAction).mockResolvedValue({
    email: "demo@example.test",
    password: "demo-password-1",
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: locales[locale].messages.demo.loginCardAction,
    }),
  );
}

// The country list of the sign-up form needs what jsdom does not have.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

async function fillRegister(locale: string) {
  const t = locales[locale].messages.auth;
  type(t.name, "Some One");
  type(t.email, "someone@example.test");
  type(t.password, "long-enough-1");
  type(t.confirmPassword, "long-enough-1");
  fireEvent.click(screen.getByRole("button", { name: t.businessCountry }));
  const greece = new Intl.DisplayNames([locale], { type: "region" }).of("GR");
  fireEvent.click(await screen.findByRole("option", { name: greece }));
  fireEvent.click(screen.getByRole("button", { name: t.register }));
}

function fillReset(locale: string) {
  const t = locales[locale].messages.auth;
  type(t.resetNewLabel, "long-enough-1");
  type(t.resetConfirmLabel, "long-enough-1");
  fireEvent.click(screen.getByRole("button", { name: t.updatePassword }));
}

function fillForgot(locale: string) {
  const t = locales[locale].messages.auth;
  type(t.email, "someone@example.test");
  fireEvent.click(screen.getByRole("button", { name: t.sendResetLink }));
}

const pages = {
  login: {
    show: () => <LoginForm demoEnabled={false} publicRegistration />,
    fill: fillLogin,
  },
  "login with the demo": {
    show: () => <LoginForm demoEnabled publicRegistration />,
    fill: fillDemo,
  },
  register: {
    show: () => <RegisterClient termsUrl={null} privacyUrl={null} />,
    fill: fillRegister,
  },
  "reset-password": {
    show: () => <ResetPasswordPage />,
    fill: fillReset,
  },
  "forgot-password": {
    show: () => <ForgotPasswordPage />,
    fill: fillForgot,
  },
} as const;

afterEach(() => {
  cleanup();
  waitHeader.current = "7";
});

describe.each(Object.keys(pages) as (keyof typeof pages)[])("%s", (name) => {
  it.each(["en", "el", "es"])(
    "shows the translated limit message with the wait time in %s",
    async (locale) => {
      reply.current = limited;
      renderIn(locale, pages[name].show());
      await pages[name].fill(locale);

      expect(await alertText()).toBe(locales[locale].text);
    },
  );

  it("shows a general limit message when the wait time is missing", async () => {
    reply.current = limited;
    waitHeader.current = null;
    renderIn("el", pages[name].show());
    await pages[name].fill("el");

    expect(await alertText()).toBe(el.auth.rateLimitedNoWait);
  });
});

describe("login errors", () => {
  it.each(["en", "el", "es"])(
    "translates a wrong password in %s",
    async (locale) => {
      reply.current = {
        error: {
          status: 401,
          code: "INVALID_EMAIL_OR_PASSWORD",
          message: "Invalid email or password",
        },
      };
      renderIn(locale, <LoginForm demoEnabled={false} publicRegistration />);
      fillLogin(locale);

      expect(await alertText()).toBe(
        locales[locale].messages.auth.invalidCredentials,
      );
    },
  );

  it("shows a general message for an unknown code", async () => {
    reply.current = {
      error: { status: 400, code: "SOMETHING_NEW", message: "Raw server text" },
    };
    renderIn("es", <LoginForm demoEnabled={false} publicRegistration />);
    fillLogin("es");

    expect(await alertText()).toBe(es.auth.somethingWentWrong);
  });
});

describe("register errors", () => {
  it("does not tell that the email is taken", async () => {
    reply.current = {
      error: {
        status: 422,
        code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
        message: "User already exists. Use another email.",
      },
    };
    renderIn("el", <RegisterClient termsUrl={null} privacyUrl={null} />);
    await fillRegister("el");

    expect(await alertText()).toBe(el.auth.signUpFailed);
  });
});

describe("reset errors", () => {
  it("says that the demo cannot start", async () => {
    renderIn("en", <LoginForm demoEnabled publicRegistration />);
    vi.mocked(getDemoCredentialsAction).mockResolvedValue({
      unavailable: true,
    });
    fireEvent.click(
      screen.getByRole("button", { name: en.demo.loginCardAction }),
    );
    expect(await alertText()).toContain(en.demo.cannotStart);
  });

  it("translates an expired link", async () => {
    reply.current = {
      error: { status: 400, code: "INVALID_TOKEN", message: "Invalid token" },
    };
    renderIn("es", <ResetPasswordPage />);
    fillReset("es");

    expect(await alertText()).toBe(es.auth.resetFailed);
  });
});

describe("forgot-password errors", () => {
  it("still reads as success for any error except the limit", async () => {
    reply.current = {
      error: { status: 500, code: "FAILED_TO_CREATE_VERIFICATION" },
    };
    renderIn("en", <ForgotPasswordPage />);
    fillForgot("en");

    expect(
      await screen.findByRole("heading", { name: en.auth.forgotSuccessTitle }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
