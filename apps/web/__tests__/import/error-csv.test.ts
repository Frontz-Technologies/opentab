import { describe, expect, it } from "vitest";
import { buildErrorCsv } from "@/lib/import/core/error-csv";
import { parseCsv } from "@/lib/import/core/parser";

const fileFor = (cells: Record<string, string>) =>
  buildErrorCsv(
    [{ row: 2, cells, messages: [{ key: "errorRowRefused" }] }],
    (key) => key,
  );

describe("the error file", () => {
  it("writes column names like its cells", () => {
    const [header] = fileFor({ "=total": "1", 'a, "b"': "2" }).split("\r\n");
    expect(header).toBe(`row_number,errors,'=total,"a, ""b"""`);
  });

  it.each(["=total", "+phone", "-net", "@handle", 'a, "b"', "'quoted'"])(
    "gives the column %s and its cell back when imported again",
    async (name) => {
      const cells = { [name]: "-5.00", other: name };
      const parsed = await parseCsv(Buffer.from(fileFor(cells)));
      expect(parsed.headers).toEqual(["row_number", "errors", name, "other"]);
      expect(parsed.rows[0]).toMatchObject(cells);
    },
  );
});
