import { describe, it, expect } from "vitest";
import { formDataToObject } from "@/lib/capabilities/form-data";

describe("formDataToObject", () => {
  it("returns a string for a single key", () => {
    const fd = new FormData();
    fd.append("title", "hello");
    expect(formDataToObject(fd)).toEqual({ title: "hello" });
  });

  it("returns an array in order for a repeated key", () => {
    const fd = new FormData();
    fd.append("tag", "a");
    fd.append("other", "x");
    fd.append("tag", "b");
    fd.append("tag", "c");
    expect(formDataToObject(fd)).toEqual({ tag: ["a", "b", "c"], other: "x" });
  });

  it("skips File values", () => {
    const fd = new FormData();
    fd.append("title", "hello");
    fd.append("file", new File(["x"], "a.txt", { type: "text/plain" }));
    expect(formDataToObject(fd)).toEqual({ title: "hello" });
  });

  it("skips keys starting with $ACTION_", () => {
    const fd = new FormData();
    fd.append("title", "hello");
    fd.append("$ACTION_123", "x");
    expect(formDataToObject(fd)).toEqual({ title: "hello" });
  });

  it("returns an empty object for an empty FormData", () => {
    expect(formDataToObject(new FormData())).toEqual({});
  });
});
