import { describe, expect, it } from "vitest";
import { validatePublish } from "../src/rules";

const ok = { title: "Egg Dragon", files: [{ path: "index.html", size: 10 }] };
const err = (body: unknown) => {
  const r = validatePublish(body);
  expect(typeof r).toBe("string");
  return r as string;
};

describe("validatePublish", () => {
  it("accepts a minimal game", () => {
    expect(validatePublish(ok)).toEqual({ title: "Egg Dragon", description: "", files: ok.files });
  });

  it("requires index.html", () => {
    expect(err({ ...ok, files: [{ path: "main.html", size: 1 }] })).toMatch(/index\.html/);
  });

  it("rejects path tricks", () => {
    for (const path of ["../x.js", "a/../b.js", "/abs.js", ".hidden.js", "a//b.js", "a\\b.js", "a b.js", "a/"])
      expect(err({ ...ok, files: [...ok.files, { path, size: 1 }] })).toMatch(/path/i);
  });

  it("rejects disallowed file types", () => {
    expect(err({ ...ok, files: [...ok.files, { path: "x.exe", size: 1 }] })).toMatch(/not allowed/);
    expect(err({ ...ok, files: [...ok.files, { path: "Makefile", size: 1 }] })).toMatch(/not allowed/);
  });

  it("enforces 25 files and 5 MB", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ path: `f${i}.js`, size: 1 }));
    expect(err({ ...ok, files: [...ok.files, ...many] })).toMatch(/Too many files/);
    expect(err({ ...ok, files: [{ path: "index.html", size: 5 * 1024 * 1024 + 1 }] })).toMatch(/5 MB/);
    expect(typeof validatePublish({ ...ok, files: [{ path: "index.html", size: 5 * 1024 * 1024 }] })).toBe("object");
  });

  it("rejects duplicates, bad sizes and bad titles", () => {
    expect(err({ ...ok, files: [...ok.files, ...ok.files] })).toMatch(/Duplicate/);
    expect(err({ ...ok, files: [{ path: "index.html", size: -1 }] })).toMatch(/size/);
    expect(err({ ...ok, files: [{ path: "index.html", size: 1.5 }] })).toMatch(/size/);
    expect(err({ ...ok, title: "" })).toMatch(/title/);
    expect(err({ ...ok, title: "x".repeat(81) })).toMatch(/title/);
  });
});
