import { describe, expect, it } from "vitest";
import { isInsecureAppUrl } from "../lib/insecure-app-url";

describe("isInsecureAppUrl", () => {
  it.each([
    "http://homelab:3456",
    "http://192.168.1.20:3000",
    "http://opentab.example.com",
  ])("flags plain HTTP on a non-loopback host: %s", (url) => {
    expect(isInsecureAppUrl(url)).toBe(true);
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
    "http://opentab.localhost:3000",
    "https://homelab:3456",
    "https://opentab.example.com",
    "",
    undefined,
    "not a url",
  ])("does not flag %s", (url) => {
    expect(isInsecureAppUrl(url)).toBe(false);
  });
});
