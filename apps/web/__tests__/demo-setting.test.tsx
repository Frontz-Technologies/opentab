// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import en from "../messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/auth-client", () => ({ signIn: { email: vi.fn() } }));
vi.mock("../app/(auth)/login/actions", () => ({
  getDemoCredentialsAction: vi.fn(),
}));

import LoginPage from "../app/(auth)/login/page";
import { LoginForm } from "../app/(auth)/login/login-form";
import { isDemoModeEnabled } from "@/lib/demo";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function offered(): boolean {
  const page = LoginPage() as ReactElement<{ demoEnabled: boolean }>;
  return page.props.demoEnabled;
}

describe("demo login setting", () => {
  // The value changes between calls with no rebuild: it is read per request.
  it.each([
    ["true", true],
    ["false", false],
    ["", false],
    ["TRUE", false],
  ])(
    "offers the demo for DEMO_SAMPLE_DATA_ENABLED=%j: %s",
    (value, expected) => {
      vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", value);
      expect(offered()).toBe(expected);
    },
  );

  it("uses the same answer as the action that creates the demo", () => {
    for (const value of ["true", "false", "", "1", "TRUE"]) {
      vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", value);
      expect(offered()).toBe(isDemoModeEnabled());
    }
  });

  it.each([
    [true, 1],
    [false, 0],
  ])("renders the card for demoEnabled=%s: %s", (demoEnabled, count) => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <LoginForm publicRegistration={false} demoEnabled={demoEnabled} />
      </NextIntlClientProvider>,
    );
    expect(screen.queryAllByTestId("login-demo-card")).toHaveLength(count);
  });
});
