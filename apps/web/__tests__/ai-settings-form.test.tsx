// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { updateAiSettings, testAiConnection, checkModelCapabilities } =
  vi.hoisted(() => ({
    updateAiSettings: vi.fn(),
    testAiConnection: vi.fn(),
    checkModelCapabilities: vi.fn(),
  }));
vi.mock("@/lib/actions/ai-settings", () => ({
  updateAiSettings,
  testAiConnection,
  deleteApiKey: vi.fn(),
  checkModelCapabilities,
}));
vi.mock("@/components/settings/ai-provider-fields", () => ({
  AiProviderFields: (props: {
    onPresetChange: (id: string) => void;
    errorKey: string | null;
  }) => (
    <>
      <button type="button" onClick={() => props.onPresetChange("anthropic")}>
        switch provider
      </button>
      <p data-testid="base-url-error">{props.errorKey}</p>
    </>
  ),
}));

import { AiSettingsForm } from "../components/settings/ai-settings-form";

const presets = [
  {
    id: "openrouter",
    baseUrl: "",
    modelHintKey: "modelHintOpenrouter",
  },
] as unknown as React.ComponentProps<typeof AiSettingsForm>["presets"];

function renderForm(
  initialCapabilities?: React.ComponentProps<
    typeof AiSettingsForm
  >["initialCapabilities"],
) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiSettingsForm
        initialData={{
          enabled: true,
          chatModel: null,
          extractionModel: null,
          apiKeyLast4: null,
          hasApiKey: false,
          receiptExtractionEnabled: false,
          apiKeyOverriddenByEnv: false,
          chatModelOverriddenByEnv: false,
          extractionModelOverriddenByEnv: false,
          baseUrl: null,
          baseUrlOverriddenByEnv: false,
        }}
        initialCapabilities={initialCapabilities}
        presets={presets}
        initialPresetId="openrouter"
        deploymentBaseUrl={null}
        baseUrlRejected={false}
      />
    </NextIntlClientProvider>,
  );
}

const field = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;

function typeAll() {
  fireEvent.change(field("chatModel"), { target: { value: "chat-model" } });
  fireEvent.change(field("extractionModel"), {
    target: { value: "extract-model" },
  });
  fireEvent.change(field("apiKey"), { target: { value: "sk-typed" } });
}

describe("AiSettingsForm after saving", () => {
  beforeEach(() => updateAiSettings.mockReset());

  it("keeps what was typed after a refused save and shows the error as an error", async () => {
    updateAiSettings.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "x" },
    });
    renderForm();
    typeAll();
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));

    const message = await screen.findByText("Failed to save AI settings.");
    expect(message.className).toContain("text-error");
    expect(message.className).not.toContain("text-primary");
    expect(field("chatModel").value).toBe("chat-model");
    expect(field("extractionModel").value).toBe("extract-model");
    expect(field("apiKey").value).toBe("sk-typed");

    // The next save sends the same values again. The button is off until the
    // first save has ended, which can be after its message shows.
    updateAiSettings.mockResolvedValue({
      ok: true,
      data: { keyCleared: false },
    });
    const save = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Save AI settings",
    });
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(updateAiSettings).toHaveBeenCalledTimes(2));
    expect(updateAiSettings.mock.calls[1][0]).toMatchObject({
      chatModel: "chat-model",
      extractionModel: "extract-model",
      apiKey: "sk-typed",
    });
  });

  it("clears only the key after a good save", async () => {
    updateAiSettings.mockResolvedValue({
      ok: true,
      data: { keyCleared: false },
    });
    renderForm();
    typeAll();
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));

    const message = await screen.findByText("Settings saved.");
    expect(message.className).toContain("text-primary");
    expect(field("chatModel").value).toBe("chat-model");
    expect(field("extractionModel").value).toBe("extract-model");
    expect(field("apiKey").value).toBe("");
  });
});

describe("AiSettingsForm test connection", () => {
  beforeEach(() => {
    testAiConnection.mockReset();
    checkModelCapabilities.mockReset();
  });

  it("tests what is typed and reports each model in words, with no key", async () => {
    testAiConnection.mockResolvedValue({
      ok: true,
      data: {
        chat: { ok: false, code: "no_tools" },
        extraction: { ok: true },
      },
    });
    renderForm();
    typeAll();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));

    const message = await screen.findByText(/Chat model: This model/);
    expect(message.closest("[role=status]")).toBe(screen.getByRole("status"));
    expect(message.textContent).toContain(
      "Chat model: This model does not support tool calling",
    );
    expect(message.textContent).toContain("Extraction model works.");
    expect(message.textContent).not.toContain("sk-typed");
    expect(testAiConnection.mock.calls[0][0]).toMatchObject({
      apiKey: "sk-typed",
      chatModel: "chat-model",
      extractionModel: "extract-model",
    });
    // Testing does not save, and does not clear what was typed.
    expect(updateAiSettings).not.toHaveBeenCalled();
    expect(field("apiKey").value).toBe("sk-typed");
  });

  it("shows tool support as unknown, with a hint, and never blocks", async () => {
    checkModelCapabilities.mockResolvedValue({
      ok: true,
      data: { tools: "unknown", image: "no", file: "unknown" },
    });
    renderForm();
    fireEvent.change(field("chatModel"), { target: { value: "new-model" } });
    fireEvent.blur(field("chatModel"));

    expect(await screen.findByText("Tools: not known")).toBeTruthy();
    expect(
      screen.getByText(/Tool support for this model is not known/),
    ).toBeTruthy();
  });
  it("keeps one live region from the start, so a result is announced", async () => {
    testAiConnection.mockResolvedValue({
      ok: true,
      data: { chat: { ok: true }, extraction: null },
    });
    renderForm();
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(region.textContent).toContain("Chat model works"),
    );
    expect(screen.getByRole("status")).toBe(region);
  });

  it("says that a test is running until the answer arrives", async () => {
    let finish: (value: unknown) => void = () => {};
    testAiConnection.mockReturnValue(new Promise((r) => (finish = r)));
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Testing the connection...",
      ),
    );
    finish({ ok: true, data: { chat: { ok: true }, extraction: null } });
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("works"),
    );
  });

  it("forgets the old model flags when the provider changes", async () => {
    renderForm({
      chat: { tools: "yes", image: "yes", file: "yes" },
      extraction: { tools: "yes", image: "no", file: "yes" },
    });
    expect(screen.getByText("Tools: yes")).toBeTruthy();
    expect(screen.getByText("Image: no")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "switch provider" }));
    expect(screen.queryByText("Tools: yes")).toBeNull();
    expect(screen.queryByText("Image: no")).toBeNull();
  });

  it("shows a refused address under the address, not as 'no longer allowed'", async () => {
    testAiConnection.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        message: "x",
        issues: [
          { path: "reason", message: "base_url_rejected" },
          { path: "baseUrl", message: "baseUrlErrorInvalid" },
        ],
      },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(screen.getByTestId("base-url-error").textContent).toBe(
        "baseUrlErrorInvalid",
      ),
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      "no longer allowed",
    );
  });

  it("ends the wait with a sentence when the server refuses the test (demo account)", async () => {
    testAiConnection.mockResolvedValue({
      ok: false,
      error: {
        code: "forbidden",
        message: "x",
        issues: [{ path: "reason", message: "demo" }],
      },
    });
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        en.common.demoNotAvailable,
      ),
    );
    // The sentence shows before the transition ends, so the button follows a moment later.
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Test connection",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
  });

  it("ends the wait with a sentence when the action throws", async () => {
    testAiConnection.mockRejectedValue(new Error("network down"));
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        en.settingsAi.testFailed,
      ),
    );
    expect(screen.getByRole("status").textContent).not.toContain("network");
  });
});
