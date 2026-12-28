import { expect, it, vi } from "vitest";
import { Invoice } from "xero-node";

const createInvoices = vi.fn();
vi.mock("../../clients/xero-client.js", () => ({
  xeroClient: { tenantId: "tenant", authenticate: vi.fn(), accountingApi: { createInvoices } },
}));
const { createXeroInvoice } = await import("../create-xero-invoice.handler.js");

it("uses the given due date, or 30 days from today", async () => {
  createInvoices.mockResolvedValue({ body: { invoices: [{ invoiceID: "i1" }] } });
  await createXeroInvoice("c1", [], Invoice.TypeEnum.ACCPAY, "B-1", "2026-12-01", "2026-12-18");
  expect(createInvoices.mock.calls[0][1].invoices[0]).toMatchObject({ date: "2026-12-01", dueDate: "2026-12-18", invoiceNumber: "B-1" });
  await createXeroInvoice("c1", [], Invoice.TypeEnum.ACCPAY);
  const expected = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  expect(createInvoices.mock.calls[1][1].invoices[0].dueDate).toBe(expected);
});
