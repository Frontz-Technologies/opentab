import { describe, expect, it } from "vitest";
import { aiKindForUrl, nativeAddressFor } from "@/lib/ai/presets";

describe("aiKindForUrl", () => {
  it.each([
    [undefined, "openrouter"],
    ["", "openrouter"],
    ["https://openrouter.ai/api/v1", "openrouter"],
    ["https://api.anthropic.com/v1", "anthropic"],
    ["https://api.anthropic.com/v1/", "anthropic"],
    ["https://api.openai.com/v1", "openai"],
    ["https://eu.api.openai.com/v1", "openai"],
    ["https://us.api.openai.com/v1", "openai"],
    ["https://generativelanguage.googleapis.com/v1beta", "google"],
    ["https://api.mistral.ai/v1", "compatible"],
    ["https://router.eu.requesty.ai/v1", "compatible"],
    ["https://llm.example.com/v1", "compatible"],
    ["https://api.anthropic.com/v1/x", "compatible"],
    ["https://proxy.example.com/api.anthropic.com/v1", "compatible"],
    ["https://generativelanguage.googleapis.com/v1beta/openai", "compatible"],
    ["https://notapi.openai.com.example.com/v1", "compatible"],
  ])("%s is %s", (url, kind) => {
    expect(aiKindForUrl(url)).toBe(kind);
  });
});

describe("nativeAddressFor", () => {
  it.each([
    ["https://api.anthropic.com", "https://api.anthropic.com/v1"],
    ["https://api.anthropic.com/v2", "https://api.anthropic.com/v1"],
    ["https://api.openai.com", "https://api.openai.com/v1"],
    ["https://eu.api.openai.com/v2", "https://eu.api.openai.com/v1"],
    [
      "https://generativelanguage.googleapis.com/v1",
      "https://generativelanguage.googleapis.com/v1beta",
    ],
    ["https://openrouter.ai/api", "https://openrouter.ai/api/v1"],
  ])("%s asks for %s", (url, address) => {
    expect(nativeAddressFor(url)).toBe(address);
  });

  it.each([
    "https://api.anthropic.com/v1",
    "https://api.openai.com/v1",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "https://llm.example.com/v1",
    "https://router.eu.requesty.ai/v1",
    "https://api.mistral.ai/v1",
    "https://api.mistral.ai",
  ])("%s is fine", (url) => {
    expect(nativeAddressFor(url)).toBeNull();
  });
});
