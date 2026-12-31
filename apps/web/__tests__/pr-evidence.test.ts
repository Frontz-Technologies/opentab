import { describe, expect, it } from "vitest";
import {
  checkLostPictures,
  checkPrEvidence,
  parseEvidenceRows,
} from "../../../scripts/pr-evidence-lib.mjs";

// The pure checks behind scripts/pr-evidence.mjs. Nothing here calls GitHub.

const check = (body: string | null, base = "main") =>
  checkPrEvidence({ body, base, defaultBranch: "main" });

const HEAD = [
  "| AC | Check | Result | Evidence |",
  "| -- | ----- | ------ | -------- |",
];
const table = (...rows: string[]) => [...HEAD, ...rows];

describe("checkPrEvidence", () => {
  it("passes when every named criterion has a row", () => {
    const body = [
      ...table(
        "| AC-1 | clicked it | Pass | ![x](https://github.com/a.png) |",
        "| 2 | ran the test | Pass | |",
      ),
      "",
      "AC-2 is covered by a unit test.",
    ].join("\n");
    expect(check(body)).toEqual([]);
  });

  it("fails a description with no table", () => {
    expect(check("just text")).toEqual([
      expect.stringContaining("no evidence table"),
    ]);
  });

  it("fails an empty description without throwing", () => {
    expect(check(null)).toEqual([expect.stringContaining("no evidence table")]);
  });

  it("fails the untouched template row", () => {
    expect(check(table("| AC-1 |  |  |  |").join("\n"))).toEqual([
      expect.stringContaining("no evidence table"),
    ]);
  });

  it("names a criterion that is mentioned but has no row", () => {
    const body = [
      ...table("| 1 | did it | Pass | |"),
      "",
      "AC-3 is covered.",
    ].join("\n");
    expect(check(body)).toEqual([expect.stringContaining("AC-3")]);
  });

  it("does not count a row inside a code fence or a comment", () => {
    const body = [
      "<!--",
      ...table("| 1 | x | Pass | |"),
      "-->",
      "```",
      ...table("| 1 | x | Pass | |"),
      "```",
    ].join("\n");
    expect(check(body)).toEqual([expect.stringContaining("no evidence table")]);
  });

  it("fails a relative image and accepts an https one", () => {
    const row = (img: string) => table(`| 1 | x | Pass | ${img} |`).join("\n");
    expect(check(row("![a](./shot.png)"))).toEqual([
      expect.stringContaining("relative"),
    ]);
    expect(check(row('<img src="shot.png">'))).toEqual([
      expect.stringContaining("relative"),
    ]);
    expect(check(row("![a](https://x.test/a.png)"))).toEqual([]);
  });

  it("ignores a relative image in a code fence or a comment", () => {
    const body = [
      ...table("| 1 | x | Pass | |"),
      "<!-- ![a](./a.png) -->",
      "```",
      "![a](./b.png)",
      "```",
    ].join("\n");
    expect(check(body)).toEqual([]);
  });

  it("does not take a number from a row that is not a criterion", () => {
    const body = [
      ...table("| Round-1 fix | retest | Pass | |"),
      "",
      "AC-1 is done.",
    ].join("\n");
    expect(check(body)).toEqual([
      expect.stringContaining("no evidence table"),
      expect.stringContaining("AC-1"),
    ]);
  });

  it("names an empty row next to a filled one", () => {
    const body = table("| AC-1 |  |  |  |", "| AC-2 | ran it | Pass | |").join(
      "\n",
    );
    expect(check(body)).toEqual([expect.stringContaining("AC-1")]);
  });

  it("ignores an image written inside inline code", () => {
    expect(
      check(table("| 1 | `![a](./b.png)` is refused | Pass | |").join("\n")),
    ).toEqual([]);
  });

  it("reads a description with CRLF line ends", () => {
    expect(check(table("| 1 | ran it | Pass | |").join("\r\n"))).toEqual([]);
  });

  it("accepts Evidence: none with a reason and no table", () => {
    expect(check("Fixes a typo.\n\nEvidence: none (docs only)")).toEqual([]);
  });

  it("fails Evidence: none without a reason", () => {
    for (const line of [
      "Evidence: none",
      "Evidence: none ()",
      "Evidence: none (  )",
    ]) {
      expect(check(line)).toEqual([
        expect.stringContaining("needs a reason"),
        expect.stringContaining("no evidence table"),
      ]);
    }
  });

  it("applies the table rules when Evidence: none comes with a criterion", () => {
    const body = "Evidence: none (docs only)\n\nAC-2 is done.";
    expect(check(body)).toEqual([expect.stringContaining("AC-2")]);
    const covered = [...table("| 2 | read it | Pass | |"), "", body].join("\n");
    expect(check(covered)).toEqual([]);
  });

  it("still checks the base and images with Evidence: none", () => {
    expect(check("Evidence: none (ci only)\n![a](./b.png)", "develop")).toEqual(
      [expect.stringContaining("develop"), expect.stringContaining("relative")],
    );
  });

  it("still flags empty rows when Evidence: none is written", () => {
    const body = [
      "Evidence: none (docs only)",
      ...table("| AC-1 |  |  |  |"),
    ].join("\n");
    expect(check(body)).toEqual([expect.stringContaining("AC-1")]);
  });

  it("reads Evidence: none as prose when a table is filled", () => {
    const body = [
      ...table("| 1 | ran it | Pass | |"),
      "",
      "Evidence: none of the screens changed.",
    ].join("\n");
    expect(check(body)).toEqual([]);
  });

  it("accepts any line that gives a reason, whatever the order", () => {
    expect(check("Evidence: none\nEvidence: none (ci only)")).toEqual([]);
    expect(check("Evidence: none (ci only)\nEvidence: none")).toEqual([]);
  });

  it("does not take Evidence: none from indented code or a comment", () => {
    expect(check("Text.\n\n    Evidence: none (docs)")).toEqual([
      expect.stringContaining("no evidence table"),
    ]);
    expect(check("<!-- Evidence: none (docs) -->")).toEqual([
      expect.stringContaining("no evidence table"),
    ]);
  });

  it("rejects the placeholder reason of the template", () => {
    for (const line of [
      "Evidence: none (reason)",
      "Evidence: none (<reason>)",
      "Evidence: none ( Reason )",
    ]) {
      expect(check(line)).toEqual([
        expect.stringContaining("needs a reason"),
        expect.stringContaining("no evidence table"),
      ]);
    }
  });

  it("accepts the opt-out line wrapped in backticks, bold or a list marker", () => {
    for (const line of [
      "`Evidence: none (docs only)`",
      "**Evidence:** none (docs only)",
      "**Evidence: none (docs only)**",
      "- Evidence: none (docs only)",
      "* Evidence: none (docs only)",
      "1. Evidence: none (docs only)",
      "_Evidence: none (docs only)_",
      "__Evidence:__ none (docs only)",
    ]) {
      expect(check(line)).toEqual([]);
    }
  });

  it("does not take a quoted opt-out followed by more text", () => {
    for (const line of [
      "- `Evidence: none (docs only)` is now accepted (was rejected)",
      "**Evidence: none (docs only)** would be wrong here (screens changed)",
      "`Evidence: none (docs only)` now passes, and so does `Evidence: none (ci only)`",
      "**Evidence: none (a)** and **Evidence: none (b)**",
      "-     Evidence: none (docs only)",
      "1.     Evidence: none (docs only)",
    ]) {
      expect(check(line)).toEqual([
        expect.stringContaining("no evidence table"),
      ]);
    }
  });

  it("still rejects the placeholder when the line is wrapped", () => {
    expect(check("`Evidence: none (reason)`")).toEqual([
      expect.stringContaining("needs a reason"),
      expect.stringContaining("no evidence table"),
    ]);
  });

  it("does not take Evidence: none from a code fence", () => {
    expect(check("```\nEvidence: none (x)\n```")).toEqual([
      expect.stringContaining("no evidence table"),
    ]);
  });

  it("fails a base other than the default branch", () => {
    expect(check(table("| 1 | x | Pass | |").join("\n"), "develop")).toEqual([
      expect.stringContaining("develop"),
    ]);
  });
});

describe("parseEvidenceRows", () => {
  it("reads several criteria from one first cell", () => {
    const body = table(
      "| 4, 6 | ok | Pass | |",
      "| AC-7 & AC-8 | ok | Pass | |",
      "| 9 (#509) | ok | Pass | |",
    ).join("\n");
    expect(parseEvidenceRows(body).covered).toEqual(new Set([4, 6, 7, 8, 9]));
  });

  it("reads every table whose first header is AC and no other", () => {
    const body = [
      ...table("| 1 | ok | Pass | |"),
      "",
      ...table("| 2 | ok | Pass | |"),
      "",
      "| Step | Check |",
      "| ---- | ----- |",
      "| 3 | ok |",
    ].join("\n");
    const { tables, covered } = parseEvidenceRows(body);
    expect(tables).toBe(2);
    expect(covered).toEqual(new Set([1, 2]));
  });

  it("finds the Check column by its header", () => {
    const body = [
      "| AC | Result | Check | Evidence |",
      "| -- | ------ | ----- | -------- |",
      "| 1 | Pass |  | |",
      "| 2 |  | looked | |",
    ].join("\n");
    expect(parseEvidenceRows(body).covered).toEqual(new Set([2]));
  });
});

describe("checkLostPictures", () => {
  const one = "https://github.com/user-attachments/assets/aaaa-1111";
  const two = "https://github.com/user-attachments/assets/bbbb-2222";
  const before = `<a href="${one}"><img src="${one}"></a>\n![two](${two})`;
  const lost = (body: string, comments: string[] = [], earlier = [before]) =>
    checkLostPictures({ body, earlier, comments });

  it("lists every picture that is gone", () => {
    const [problem, ...rest] = lost("New text.");
    expect(rest).toEqual([]);
    expect(problem).toContain(one);
    expect(problem).toContain(two);
  });

  it("lists only the one that is gone", () => {
    const [problem] = lost(`![one](${one})`);
    expect(problem).toContain(two);
    expect(problem).not.toContain(one);
  });

  it("passes when the pictures are in the description or a comment", () => {
    expect(lost(before)).toEqual([]);
    expect(lost(`![one](${one})`, [`moved: ${two}`])).toEqual([]);
  });

  it("counts a picture only in a comment of the live text as gone", () => {
    expect(lost(`<!-- ${one} ${two} -->`)).toHaveLength(1);
  });

  it("finds an https image and a video link that are not img uploads", () => {
    const earlier = [`![a](https://x.test/a.png)\n\n${one}`];
    const [problem] = lost("", [], earlier);
    expect(problem).toContain("https://x.test/a.png");
    expect(problem).toContain(one);
  });

  it("ignores links that were never shown", () => {
    const earlier = [`<!-- ![a](${one}) -->\n\`![b](${two})\``];
    expect(lost("", [], earlier)).toEqual([]);
  });

  it("passes with a line that says why they were replaced", () => {
    expect(lost("Pictures replaced: the button moved")).toEqual([]);
    expect(lost("- pictures replaced: new run")).toEqual([]);
  });

  it("does not take the line without a reason", () => {
    expect(lost("Pictures replaced:")).toHaveLength(1);
    expect(lost("Pictures replaced: <why>")).toHaveLength(1);
    expect(lost("<!-- Pictures replaced: x -->")).toHaveLength(1);
  });

  it("passes without an edit history", () => {
    expect(lost("text", [], [])).toEqual([]);
  });
});
