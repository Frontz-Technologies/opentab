import { describe, expect, it } from "vitest";
import {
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
