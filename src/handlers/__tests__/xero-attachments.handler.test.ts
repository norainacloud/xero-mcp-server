import http from "node:http";
import { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountingApi } from "xero-node";

import { sha256Hex } from "../../helpers/attachment-file.js";

// The real xero-node SDK against a local HTTP server, so the test sees the bytes on the wire.
const holder = vi.hoisted(() => ({ api: undefined as unknown }));
vi.mock("../../clients/xero-client.js", () => ({
  xeroClient: {
    tenantId: "tenant",
    authenticate: vi.fn(),
    get accountingApi() {
      return holder.api;
    },
  },
}));

const { addXeroAttachment, listXeroAttachments } = await import("../xero-attachments.handler.js");

const file = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 255, 254, 13, 10, 0x80, 0xc3, 0x28]);
const sha256 = sha256Hex(file);
const id = "11111111-2222-3333-4444-555555555555";

let existing: object[] = [];
let status = 200;
const requests: { method: string; url: string; type?: string; body: Buffer }[] = [];
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    requests.push({ method: req.method!, url: req.url!, type: req.headers["content-type"], body });
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      Attachments: req.method === "PUT"
        ? [{ AttachmentID: "a1", FileName: "bill 1.pdf", MimeType: "application/pdf", ContentLength: body.length }]
        : existing,
    }));
  });
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  holder.api = new AccountingApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
afterAll(() => server.close());
beforeEach(() => {
  existing = [];
  status = 200;
  requests.length = 0;
});

const input = (over = {}) => ({
  recordType: "invoice" as const,
  recordId: id,
  fileName: "bill 1.pdf",
  includeOnline: false,
  source: { content: file.toString("base64"), sha256, part: 1, parts: 1 },
  ...over,
});

describe("addXeroAttachment", () => {
  it.each([
    ["invoice", "Invoices"],
    ["credit-note", "CreditNotes"],
    ["bank-transaction", "BankTransactions"],
  ] as const)("uploads the exact bytes to a %s", async (recordType, folder) => {
    const r = await addXeroAttachment(input({ recordType }));
    expect(r.error).toBeNull();
    expect(r.result).toMatchObject({ status: "attached", attachment: { attachmentID: "a1" } });
    const put = requests.find((q) => q.method === "PUT")!;
    expect(put.url.split("?")[0]).toBe(`/${folder}/${id}/Attachments/bill%201.pdf`);
    expect(put.type).toBe("application/pdf");
    expect(put.body.equals(file)).toBe(true);
  });

  it("calls Xero only once every part has arrived", async () => {
    const part = (n: number, b: Buffer) => input({ source: { content: b.toString("base64"), sha256, part: n, parts: 2 } });
    const first = await addXeroAttachment(part(1, file.subarray(0, 6)));
    expect(first.result).toEqual({ status: "incomplete", missing: [2] });
    expect(requests).toHaveLength(0);
    const second = await addXeroAttachment(part(2, file.subarray(6)));
    expect(second.result).toMatchObject({ status: "attached" });
    expect(requests.at(-1)!.body.equals(file)).toBe(true);
  });

  it("never overwrites: same file is reported, same name with other content is refused", async () => {
    existing = [{ AttachmentID: "old", FileName: "Bill 1.pdf", ContentLength: file.length }];
    expect((await addXeroAttachment(input())).result).toMatchObject({ status: "already-attached" });
    existing = [{ AttachmentID: "old", FileName: "bill 1.pdf", ContentLength: 5 }];
    expect((await addXeroAttachment(input())).error).toMatch(/already attached with other content/);
    expect(requests.some((q) => q.method === "PUT")).toBe(false);
  });

  it("refuses an eleventh attachment and a damaged file", async () => {
    existing = Array.from({ length: 10 }, (_, i) => ({ FileName: `${i}.pdf`, ContentLength: 1 }));
    expect((await addXeroAttachment(input())).error).toMatch(/10 attachments/);
    const r = await addXeroAttachment(input({ source: { content: "AAAA", sha256, part: 1, parts: 1 } }));
    expect(r.error).toMatch(/damaged/);
    expect(requests.some((q) => q.method === "PUT")).toBe(false);
  });

  it.each([401, 403])("explains the missing scope on %i", async (code) => {
    status = code;
    expect((await addXeroAttachment(input())).error).toMatch(/accounting\.attachments/);
    expect((await listXeroAttachments("invoice", id)).error).toMatch(/xero-mcp-login/);
  });
});
