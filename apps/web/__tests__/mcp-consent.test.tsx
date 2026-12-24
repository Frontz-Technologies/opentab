// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { ConsentCard } from "../app/(auth)/consent/consent-card";
import { canUseMcp, describeConsent } from "@/lib/mcp";

const CLIENT = {
  name: "Example Assistant",
  redirectUris: ["https://client.example.com/callback"],
  disabled: false,
};
const PARAMS = {
  clientId: "https://client.example.com/client.json",
  redirectUri: "https://client.example.com/callback",
  scope: "mcp:read offline_access",
};

describe("describeConsent", () => {
  it("shows the name and the host, and no redirect host when they match", () => {
    expect(describeConsent(PARAMS, CLIENT, "owner")).toEqual({
      kind: "ok",
      clientName: "Example Assistant",
      clientHost: "client.example.com",
      redirectHost: null,
      scopes: ["mcp:read", "offline_access"],
      canSuggest: false,
    });
  });

  describe("the box to suggest changes", () => {
    const ASK = { ...PARAMS, scope: "mcp:read mcp:write offline_access" };
    const suggest = (params: typeof ASK, role: string, demo = false) => {
      const v = describeConsent(params, CLIENT, role, demo);
      return v.kind === "ok" && v.canSuggest;
    };
    it("is offered when write was asked and the role may write", () => {
      expect(suggest(ASK, "owner")).toBe(true);
      expect(suggest(ASK, "admin")).toBe(true);
    });
    it("is not offered when write was not asked", () => {
      expect(suggest(PARAMS, "owner")).toBe(false);
    });
    it("is not offered to an accountant, who still connects read only", () => {
      expect(suggest(ASK, "accountant")).toBe(false);
      expect(describeConsent(ASK, CLIENT, "accountant").kind).toBe("ok");
    });
    it("is not offered to the demo account", () => {
      expect(suggest(ASK, "owner", true)).toBe(false);
    });
    it("needs read beside write", () => {
      const v = describeConsent(
        { ...ASK, scope: "mcp:write" },
        CLIENT,
        "owner",
      );
      expect(v.kind).toBe("invalid");
    });
  });

  it("shows the redirect host when it differs from the client host", () => {
    const view = describeConsent(
      { ...PARAMS, redirectUri: "https://other.example.org/cb" },
      { ...CLIENT, redirectUris: ["https://other.example.org/cb"] },
      "owner",
    );
    expect(view).toMatchObject({
      kind: "ok",
      redirectHost: "other.example.org",
    });
  });

  it("strips links, markup and line breaks from a hostile client name", () => {
    const view = describeConsent(
      PARAMS,
      {
        ...CLIENT,
        name:
          "<img src=x onerror=alert(1)> [Your bank](https://evil.example)\nhttps://evil.example/login " +
          "x".repeat(200),
      },
      "owner",
    );
    if (view.kind !== "ok") throw new Error("expected ok");
    expect(view.clientName).not.toMatch(/[<>[\]()\n]|https?:/);
    expect(view.clientName.length).toBeLessThanOrEqual(60);
  });

  it.each(["mailto:someone@example.com", "data:text/plain,hi"])(
    "is invalid when the redirect address %s has no host",
    (redirectUri) => {
      const client = { ...CLIENT, redirectUris: [redirectUri] };
      expect(
        describeConsent({ ...PARAMS, redirectUri }, client, "owner"),
      ).toEqual({ kind: "invalid" });
    },
  );

  it("accepts another port on a loopback address, and no other change", () => {
    const client = { ...CLIENT, redirectUris: ["http://localhost/callback"] };
    const ask = (redirectUri: string) =>
      describeConsent({ ...PARAMS, redirectUri }, client, "owner").kind;
    expect(ask("http://localhost:53682/callback")).toBe("ok");
    expect(ask("http://localhost:53682/other")).toBe("invalid");
    expect(ask("http://127.0.0.1:53682/callback")).toBe("invalid");
    expect(ask("https://localhost:53682/callback")).toBe("invalid");
    const web = { ...CLIENT, redirectUris: ["https://client.example.com/cb"] };
    expect(
      describeConsent(
        { ...PARAMS, redirectUri: "https://client.example.com:8443/cb" },
        web,
        "owner",
      ).kind,
    ).toBe("invalid");
  });

  it("falls back to the host when the name is empty after cleaning", () => {
    const view = describeConsent(PARAMS, { ...CLIENT, name: "<>" }, "owner");
    expect(view).toMatchObject({ clientName: "client.example.com" });
  });

  it.each([
    ["an unknown client", undefined, PARAMS],
    ["a disabled client", { ...CLIENT, disabled: true }, PARAMS],
    [
      "a redirect it never registered",
      CLIENT,
      { ...PARAMS, redirectUri: "https://evil.example/cb" },
    ],
    ["a missing redirect", CLIENT, { ...PARAMS, redirectUri: undefined }],
    ["another scope", CLIENT, { ...PARAMS, scope: "mcp:read mcp:admin" }],
    ["openid", CLIENT, { ...PARAMS, scope: "openid mcp:read" }],
    ["no data scope", CLIENT, { ...PARAMS, scope: "offline_access" }],
  ])("is invalid for %s", (_n, client, params) => {
    expect(describeConsent(params, client, "owner")).toEqual({
      kind: "invalid",
    });
  });

  it.each([
    ["owner", true],
    ["admin", true],
    ["accountant", true],
    ["member", false],
    ["", false],
  ])("role %s allowed: %s", (role, allowed) => {
    expect(canUseMcp(role)).toBe(allowed);
    if (!allowed) {
      expect(describeConsent(PARAMS, CLIENT, role)).toEqual({
        kind: "forbidden",
      });
    }
  });
});

type Answer = (accept: boolean, suggest: boolean) => Promise<string | null>;

function renderCard(
  onAnswer = vi.fn<Answer>(
    async () => "https://client.example.com/callback?code=1",
  ),
  canSuggest = false,
) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ConsentCard
        clientName="Example Assistant"
        clientHost="client.example.com"
        redirectHost="other.example.org"
        canSuggest={canSuggest}
        onAnswer={onAnswer}
      />
    </NextIntlClientProvider>,
  );
  return onAnswer;
}

describe("ConsentCard", () => {
  it("shows name, host, redirect host and the read-only wording", () => {
    renderCard();
    expect(screen.getByTestId("consent-client-name").textContent).toBe(
      "Example Assistant",
    );
    expect(screen.getByTestId("consent-client-host").textContent).toBe(
      "client.example.com",
    );
    expect(screen.getByTestId("consent-redirect-host").textContent).toBe(
      "other.example.org",
    );
    expect(
      screen.getByText(/Read-only access to your organisation's books/),
    ).toBeTruthy();
  });

  // jsdom has no layout, so this pins the classes that stop a sideways scroll
  // on a 320 px phone: labels may wrap, a name with no break may break.
  it("lets button labels and an unbroken name wrap", () => {
    renderCard();
    for (const label of ["Deny", "Allow read-only access"]) {
      const cls = screen.getByText(label).className;
      expect(cls).toContain("whitespace-normal");
      expect(cls).not.toContain("whitespace-nowrap");
    }
    expect(screen.getByTestId("consent-client-name").className).toContain(
      "overflow-wrap:anywhere",
    );
  });

  it("renders a hostile name as text, not markup", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConsentCard
          clientName={'<img src=x onerror="alert(1)">'}
          clientHost="client.example.com"
          redirectHost={null}
          canSuggest={false}
          onAnswer={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("consent-client-name").textContent).toContain(
      "<img",
    );
  });

  it("sends deny and allow to the server, and shows a plain error on failure", async () => {
    const onAnswer = renderCard(vi.fn<Answer>(async () => null));
    fireEvent.click(screen.getByText("Deny"));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(false, false));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Something went wrong. Try again.",
      ),
    );
    fireEvent.click(screen.getByText("Allow read-only access"));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(true, false));
  });

  it("ignores a second click while an answer is pending", async () => {
    let release: (v: string | null) => void = () => {};
    const onAnswer = vi.fn<Answer>(
      () => new Promise<string | null>((r) => (release = r)),
    );
    renderCard(onAnswer);
    fireEvent.click(screen.getByText("Allow read-only access"));
    fireEvent.click(screen.getByText("Deny"));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    release(null);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });

  describe("suggest box", () => {
    const BOX =
      "May suggest changes. Each one waits for your approval in OpenTab.";
    it("is absent unless offered", () => {
      renderCard();
      expect(screen.queryByRole("checkbox")).toBeNull();
    });
    it("starts unticked and is reachable by keyboard with a label", () => {
      renderCard(undefined, true);
      const box = screen.getByRole("checkbox", { name: BOX });
      expect(box.getAttribute("aria-checked")).toBe("false");
      expect(box.hasAttribute("disabled")).toBe(false);
    });
    it("sends suggest only when ticked", async () => {
      const onAnswer = renderCard(undefined, true);
      fireEvent.click(screen.getByText("Allow read-only access"));
      await waitFor(() =>
        expect(onAnswer).toHaveBeenLastCalledWith(true, false),
      );
    });
    it("sends suggest when ticked, and the button says so", async () => {
      const onAnswer = renderCard(undefined, true);
      fireEvent.click(screen.getByRole("checkbox", { name: BOX }));
      fireEvent.click(screen.getByText("Allow access with suggestions"));
      await waitFor(() =>
        expect(onAnswer).toHaveBeenLastCalledWith(true, true),
      );
    });
    it("denying never carries suggest", async () => {
      const onAnswer = renderCard(undefined, true);
      fireEvent.click(screen.getByRole("checkbox", { name: BOX }));
      fireEvent.click(screen.getByText("Deny"));
      await waitFor(() =>
        expect(onAnswer).toHaveBeenLastCalledWith(false, false),
      );
    });
  });
});
