import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `t:${key}`,
}));

import { MydataQr } from "@/app/(app)/invoices/[id]/mydata-qr";

describe("MydataQr", () => {
  it("renders a QR image and caption for a stored link", async () => {
    const html = renderToStaticMarkup(
      await MydataQr({ qrUrl: "https://example.test/qr?mark=400000000000001" }),
    );
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('alt="t:mydataQrAlt"');
    expect(html).toContain("t:mydataQrCaption");
  });

  it.each([null, ""])("renders nothing for %j", async (qrUrl) => {
    expect(await MydataQr({ qrUrl })).toBeNull();
  });
});
