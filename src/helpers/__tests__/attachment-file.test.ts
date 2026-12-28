import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkFileName, MAX_FILE_BYTES, PartStore, readLocalFile, sha256Hex } from "../attachment-file.js";

const file = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
const sha256 = sha256Hex(file);
const b64 = (b: Buffer) => b.toString("base64");

describe("checkFileName", () => {
  it("accepts documents and gives their type", () => {
    expect(checkFileName(" Invoice 1.PDF ")).toEqual({ fileName: "Invoice 1.PDF", mimeType: "application/pdf" });
  });
  it.each(["../a.pdf", "a/b.pdf", "a\\b.pdf", "", "a\n.pdf", "run.exe", "page.html", "noextension"])("refuses %j", (n) => {
    expect(() => checkFileName(n)).toThrow();
  });
});

describe("PartStore", () => {
  it("joins parts sent out of order and repeated", () => {
    const store = new PartStore();
    const p1 = { content: b64(file.subarray(0, 600)), sha256, part: 1, parts: 2 };
    const p2 = { content: b64(file.subarray(600)), sha256: sha256.toUpperCase(), part: 2, parts: 2 };
    expect(store.add("t", p2)).toEqual({ missing: [1] });
    expect(store.add("t", p2)).toEqual({ missing: [1] });
    expect(store.add("t", p1)).toEqual({ bytes: file });
  });

  it("refuses a file whose hash does not match, and forgets its parts", () => {
    const store = new PartStore();
    const damaged = Buffer.from(file);
    damaged[10] ^= 1;
    expect(() => store.add("t", { content: b64(damaged), sha256, part: 1, parts: 1 })).toThrow(/damaged/);
    expect(store.add("t", { content: b64(file), sha256, part: 1, parts: 1 })).toEqual({ bytes: file });
  });

  it("keeps uploads for different records apart", () => {
    const store = new PartStore();
    store.add("a", { content: b64(file.subarray(0, 600)), sha256, part: 1, parts: 2 });
    expect(store.add("b", { content: b64(file.subarray(600)), sha256, part: 2, parts: 2 })).toEqual({ missing: [1] });
  });

  it("drops unfinished uploads after 30 minutes and limits how many wait", () => {
    let now = 0;
    const store = new PartStore(() => now);
    const add = (t: string) => store.add(t, { content: "AAAA", sha256, part: 1, parts: 2 });
    for (const t of ["1", "2", "3", "4", "5"]) add(t);
    expect(() => add("6")).toThrow(/Too many/);
    now = 31 * 60 * 1000;
    expect(add("6")).toEqual({ missing: [2] });
  });

  it("refuses bad base64, bad hashes and files over 10 MB", () => {
    const store = new PartStore();
    expect(() => store.add("t", { content: "not base64!", sha256, part: 1, parts: 1 })).toThrow(/base64/);
    expect(() => store.add("t", { content: "AAAA", sha256: "abc", part: 1, parts: 1 })).toThrow(/sha256/);
    expect(() => store.add("t", { content: "AAAA", sha256, part: 2, parts: 1 })).toThrow(/part/);
    expect(() => store.add("t", { content: b64(Buffer.alloc(MAX_FILE_BYTES + 3)), sha256, part: 1, parts: 1 })).toThrow(/10 MB/);
  });
});

describe("readLocalFile", () => {
  let root: string;
  let base: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "xero-att-"));
    base = path.join(root, "files");
    fs.mkdirSync(base);
    fs.writeFileSync(path.join(base, "ok.pdf"), file);
    fs.writeFileSync(path.join(base, "..name.pdf"), file);
    fs.writeFileSync(path.join(base, "empty.pdf"), "");
    fs.writeFileSync(path.join(root, "token.json"), "secret");
    fs.symlinkSync(path.join(root, "token.json"), path.join(base, "link.pdf"));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("reads files inside the folder, by relative or absolute path", async () => {
    expect(await readLocalFile("ok.pdf", base)).toEqual(file);
    expect(await readLocalFile(path.join(base, "ok.pdf"), base)).toEqual(file);
    expect(await readLocalFile("..name.pdf", base)).toEqual(file);
  });
  it("refuses paths and links that leave the folder", async () => {
    await expect(readLocalFile("../token.json", base)).rejects.toThrow(/outside/);
    await expect(readLocalFile(path.join(root, "token.json"), base)).rejects.toThrow(/outside/);
    await expect(readLocalFile("link.pdf", base)).rejects.toThrow(/outside/);
  });
  it("refuses folders, missing and empty files, and everything when no folder is set", async () => {
    await expect(readLocalFile(".", base)).rejects.toThrow();
    await expect(readLocalFile("nope.pdf", base)).rejects.toThrow(/not found/);
    await expect(readLocalFile("empty.pdf", base)).rejects.toThrow(/empty/);
    await expect(readLocalFile("ok.pdf", "")).rejects.toThrow(/XERO_ATTACHMENTS_DIR/);
  });
});
