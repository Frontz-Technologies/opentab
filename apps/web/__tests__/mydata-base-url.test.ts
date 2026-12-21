import { afterEach, describe, expect, it, vi } from "vitest";
import { mydataBaseUrl } from "@/lib/country/providers/gr/integrations/mydata/base-url";

afterEach(() => vi.unstubAllEnvs());

describe("mydataBaseUrl", () => {
  it("gives the default of each environment", () => {
    expect(mydataBaseUrl("production")).toBe("https://mydatapi.aade.gr/myDATA");
    expect(mydataBaseUrl("sandbox")).toBe("https://mydataapidev.aade.gr");
  });

  it("uses MYDATA_API_BASE_URL for both environments when it is listed", () => {
    vi.stubEnv("MYDATA_API_BASE_URL", "http://fake.test:8081/");
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "fake.test:8081");
    expect(mydataBaseUrl("production")).toBe("http://fake.test:8081");
    expect(mydataBaseUrl("sandbox")).toBe("http://fake.test:8081");
  });

  it("refuses an override that is not on the allowlist with a setup code", () => {
    vi.stubEnv("MYDATA_API_BASE_URL", "https://other.test");
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "");
    expect(() => mydataBaseUrl("production")).toThrowError(
      expect.objectContaining({ code: "setup" }),
    );
  });
});
