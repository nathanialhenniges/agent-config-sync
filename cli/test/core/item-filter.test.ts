import { describe, it, expect } from "vitest";
import { applyItemFilter, matchesGlob } from "@src/core/item-filter.js";

const items = (...names: string[]) => names.map((name) => ({ name }));

describe("matchesGlob", () => {
  it("matches a literal name", () => {
    expect(matchesGlob("foo", "foo")).toBe(true);
    expect(matchesGlob("foo", "bar")).toBe(false);
  });

  it("supports the * wildcard", () => {
    expect(matchesGlob("foobar", "foo*")).toBe(true);
    expect(matchesGlob("xfoo", "foo*")).toBe(false);
    expect(matchesGlob("anything", "*")).toBe(true);
  });

  it("supports the ? single-char wildcard", () => {
    expect(matchesGlob("fo", "f?")).toBe(true);
    expect(matchesGlob("foo", "f?")).toBe(false);
  });

  it("anchors the whole name", () => {
    expect(matchesGlob("afoob", "foo")).toBe(false);
  });

  it("escapes regex metacharacters", () => {
    expect(matchesGlob("a.b", "a.b")).toBe(true);
    expect(matchesGlob("axb", "a.b")).toBe(false);
  });
});

describe("applyItemFilter", () => {
  it("returns all items when there is no filter", () => {
    expect(applyItemFilter(items("a", "b")).map((i) => i.name)).toEqual([
      "a",
      "b",
    ]);
  });

  it("include whitelists by glob", () => {
    expect(
      applyItemFilter(items("foo", "foobar", "baz"), {
        include: ["foo*"],
      }).map((i) => i.name),
    ).toEqual(["foo", "foobar"]);
  });

  it("exclude drops matching items", () => {
    expect(
      applyItemFilter(items("a", "a-wip", "b-wip"), {
        exclude: ["*-wip"],
      }).map((i) => i.name),
    ).toEqual(["a"]);
  });

  it("applies include first, then exclude", () => {
    expect(
      applyItemFilter(items("foo", "foo-wip", "bar"), {
        include: ["foo*"],
        exclude: ["*-wip"],
      }).map((i) => i.name),
    ).toEqual(["foo"]);
  });

  it("treats an empty include array as no restriction", () => {
    expect(
      applyItemFilter(items("a", "b"), { include: [] }).map((i) => i.name),
    ).toEqual(["a", "b"]);
  });
});
