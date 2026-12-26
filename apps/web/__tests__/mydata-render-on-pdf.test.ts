import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { MydataIntegration } from "@/lib/country/providers/gr/integrations/mydata";

const render = (externalId: string | null, qrUrl: string | null) =>
  MydataIntegration.renderOnPdf!({
    invoice: { invoiceNumber: "A-1" },
    submission: { externalId, qrUrl },
  });

describe("the myDATA block of a PDF", () => {
  it("escapes the MARK", async () => {
    const html = await render('<img src=x onerror=1>"&', null);
    expect(html).toContain("&lt;img src=x onerror=1&gt;&quot;&amp;");
    expect(html).not.toContain("<img");
  });

  it("drops a QR address that is not http(s)", async () => {
    expect(await render(null, "javascript:alert(1)")).toBe("");
    expect(await render("M-1", "javascript:alert(1)")).not.toContain("<img");
  });

  it("prints the QR code of an https address", async () => {
    const html = await render("M-1", "https://qr.example/1");
    expect(html).toContain('<img src="data:image/png');
  });
});
