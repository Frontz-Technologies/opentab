import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS } from "@opentab/db/schema";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `t:${key}`,
}));

import { MydataQr } from "@/app/(app)/invoices/[id]/mydata-qr";

const LINK = "https://example.test/qr?mark=400000000000001";

describe("MydataQr", () => {
  it("renders a QR image and caption for a confirmed submission", async () => {
    const html = renderToStaticMarkup(
      await MydataQr({ qrUrl: LINK, status: STATUS.CONFIRMED }),
    );
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('alt="t:mydataQrAlt"');
    expect(html).toContain("t:mydataQrCaption");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href");
  });

  it.each([null, ""])("renders nothing for link %j", async (qrUrl) => {
    expect(await MydataQr({ qrUrl, status: STATUS.CONFIRMED })).toBeNull();
  });

  it.each([
    ["pending", STATUS.PENDING],
    ["failed", STATUS.FAILED],
    ["cancelled", STATUS.CANCELLED],
    ["none", null],
  ])("renders nothing when the submission is %s", async (_name, status) => {
    expect(await MydataQr({ qrUrl: LINK, status })).toBeNull();
  });
});
