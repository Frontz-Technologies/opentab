// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const { updateAiSettings } = vi.hoisted(() => ({ updateAiSettings: vi.fn() }));
vi.mock("@/lib/actions/ai-settings", () => ({
  updateAiSettings,
  testAiConnection: vi.fn(),
  deleteApiKey: vi.fn(),
  checkModelCapabilities: vi.fn(),
}));
vi.mock("@/components/settings/ai-provider-fields", () => ({
  AiProviderFields: () => null,
}));

import { AiSettingsForm } from "../components/settings/ai-settings-form";

const presets = [
  {
    id: "openrouter",
    baseUrl: "",
    modelHintKey: "modelHintOpenrouter",
  },
] as unknown as React.ComponentProps<typeof AiSettingsForm>["presets"];

function renderForm() {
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
