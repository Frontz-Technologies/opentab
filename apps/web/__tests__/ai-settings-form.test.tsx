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

describe("AiSettingsForm model flags", () => {
  beforeEach(() => {
    testAiConnection.mockReset();
    checkModelCapabilities.mockReset();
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
});
