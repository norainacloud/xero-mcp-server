import { beforeEach, describe, expect, it, vi } from "vitest";
import { Invoice } from "xero-node";

const getInvoice = vi.fn();
const updateInvoice = vi.fn();

vi.mock("../../clients/xero-client.js", () => ({
  xeroClient: {
    tenantId: "tenant",
    authenticate: vi.fn(),
    accountingApi: { getInvoice, updateInvoice },
  },
}));

const { updateXeroInvoiceQuantities } = await import("../update-xero-invoice-quantities.handler.js");

// Shaped like INV_2469 (Virtual-Lautriv): 4-decimal prices and a 100 % discount on IPv4.
function draft(overrides: Partial<Record<string, number>> = {}) {
  return {
    invoiceID: "inv1",
    invoiceNumber: "INV_2469",
    status: Invoice.StatusEnum.DRAFT,
    subTotal: 1386.12,
    lineItems: [
      { lineItemID: "l-cpu", description: "vCPU (replicated)", quantity: overrides.cpu ?? 12, unitAmount: 18,
        itemCode: "H-vCPUr", accountCode: "200", taxType: "TAX007", lineAmount: 216 },
      { lineItemID: "l-ssd", description: "1 GB SSD", quantity: overrides.ssd ?? 910, unitAmount: 0.0625,
        itemCode: "H-storGBSSDn", accountCode: "200", taxType: "TAX007", lineAmount: 56.88 },
      { lineItemID: "l-ip", description: "IPv4 Addresses", quantity: 64, unitAmount: 1, itemCode: "IPv4",
        accountCode: "201", taxType: "TAX007", discountRate: 100, lineAmount: 0 },
    ],
  };
}

describe("updateXeroInvoiceQuantities", () => {
  beforeEach(() => { getInvoice.mockReset(); updateInvoice.mockReset(); });

  it("dry run computes new amounts and writes nothing", async () => {
    getInvoice.mockResolvedValue({ body: { invoices: [draft()] } });
    const r = await updateXeroInvoiceQuantities("inv1", [
      { lineItemID: "l-cpu", quantity: 14 },
      { lineItemID: "l-ssd", quantity: 1300 },
    ], true);
    expect(r.isError).toBe(false);
    expect(updateInvoice).not.toHaveBeenCalled();
    expect(r.result!.changes.map((c) => c.newLineAmount)).toEqual([252, 81.25]);
    expect(getInvoice).toHaveBeenCalledWith("tenant", "inv1", 4, expect.anything());
  });

  it("sends every line back with exact price and discount, changing only quantities", async () => {
    getInvoice
      .mockResolvedValueOnce({ body: { invoices: [draft()] } })
      .mockResolvedValueOnce({ body: { invoices: [draft({ cpu: 14 })] } });
    updateInvoice.mockResolvedValue({ body: { invoices: [{}] } });

    const r = await updateXeroInvoiceQuantities("inv1", [{ lineItemID: "l-cpu", quantity: 14 }], false);

    const sent = updateInvoice.mock.calls[0][2].invoices[0].lineItems;
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({ lineItemID: "l-cpu", quantity: 14, unitAmount: 18 });
    expect(sent[1]).toMatchObject({ lineItemID: "l-ssd", quantity: 910, unitAmount: 0.0625 });
    expect(sent[2]).toMatchObject({ lineItemID: "l-ip", quantity: 64, discountRate: 100, accountCode: "201" });
    expect(updateInvoice.mock.calls[0][3]).toBe(4); // unitdp
    expect(r.result!.verificationErrors).toEqual([]);
  });

  it("reports a field that changed unexpectedly after the write", async () => {
    const after = draft({ cpu: 14 });
    after.lineItems[2] = { ...after.lineItems[2], discountRate: undefined } as never;
    getInvoice
      .mockResolvedValueOnce({ body: { invoices: [draft()] } })
      .mockResolvedValueOnce({ body: { invoices: [after] } });
    updateInvoice.mockResolvedValue({ body: { invoices: [{}] } });

    const r = await updateXeroInvoiceQuantities("inv1", [{ lineItemID: "l-cpu", quantity: 14 }], false);
    expect(r.result!.verificationErrors.join()).toContain("discountRate");
  });

  it("refuses non-draft invoices and unknown lines", async () => {
    getInvoice.mockResolvedValue({ body: { invoices: [{ ...draft(), status: Invoice.StatusEnum.AUTHORISED }] } });
    expect((await updateXeroInvoiceQuantities("inv1", [{ lineItemID: "l-cpu", quantity: 1 }], false)).isError).toBe(true);

    getInvoice.mockResolvedValue({ body: { invoices: [draft()] } });
    const r = await updateXeroInvoiceQuantities("inv1", [{ lineItemID: "nope", quantity: 1 }], false);
    expect(r.isError).toBe(true);
    expect(updateInvoice).not.toHaveBeenCalled();
  });

  it("sets account and tax only on the lines that ask for it", async () => {
    const base = draft();
    base.lineItems.push({ lineItemID: "l-bw", description: "1 GB egress data transfer", quantity: 0,
      unitAmount: 0.025, itemCode: "H-bwGB", accountCode: undefined, taxType: undefined, lineAmount: 0 } as never);
    const after = JSON.parse(JSON.stringify(base));
    after.lineItems[3] = { ...after.lineItems[3], quantity: 9943, accountCode: "200", taxType: "TAX007" };
    getInvoice
      .mockResolvedValueOnce({ body: { invoices: [base] } })
      .mockResolvedValueOnce({ body: { invoices: [after] } });
    updateInvoice.mockResolvedValue({ body: { invoices: [{}] } });

    const r = await updateXeroInvoiceQuantities("inv1",
      [{ lineItemID: "l-bw", quantity: 9943, accountCode: "200", taxType: "TAX007" }], false);

    const sent = updateInvoice.mock.calls[0][2].invoices[0].lineItems;
    expect(sent[3]).toMatchObject({ lineItemID: "l-bw", quantity: 9943, accountCode: "200", taxType: "TAX007" });
    expect(sent[2]).toMatchObject({ lineItemID: "l-ip", accountCode: "201", discountRate: 100 });
    expect(r.result!.changes[0]).toMatchObject({ oldAccountCode: undefined, newAccountCode: "200", newTaxType: "TAX007" });
    expect(r.result!.verificationErrors).toEqual([]);
  });

  it("appends new lines and keeps existing ones", async () => {
    const after = draft({ cpu: 14 });
    after.lineItems.push({ lineItemID: "l-new", description: "vCPU Replicated, 1yr All Upfront", quantity: 10.51,
      unitAmount: 132, itemCode: "VCPU-R-1yrAU", accountCode: "222", taxType: "TAX007", lineAmount: 1387.32 } as never);
    getInvoice
      .mockResolvedValueOnce({ body: { invoices: [draft()] } })
      .mockResolvedValueOnce({ body: { invoices: [after] } });
    updateInvoice.mockResolvedValue({ body: { invoices: [{}] } });

    const r = await updateXeroInvoiceQuantities("inv1", [{ lineItemID: "l-cpu", quantity: 14 }], false, [
      { description: "vCPU Replicated, 1yr All Upfront", quantity: 10.51, unitAmount: 132,
        itemCode: "VCPU-R-1yrAU", accountCode: "222", taxType: "TAX007" },
    ]);

    const sent = updateInvoice.mock.calls[0][2].invoices[0].lineItems;
    expect(sent).toHaveLength(4);
    expect(sent[3]).toMatchObject({ itemCode: "VCPU-R-1yrAU", quantity: 10.51, unitAmount: 132 });
    expect(sent[3].lineItemID).toBeUndefined();
    expect(r.result!.added[0].lineAmount).toBe(1387.32);
    expect(r.result!.verificationErrors).toEqual([]);
  });

  it("does not flag account/tax cleared by Xero on zero-amount lines", async () => {
    const before = draft();
    before.lineItems.push({ lineItemID: "l-z", description: "1 GB egress data transfer", quantity: 100,
      unitAmount: 0.025, accountCode: "200", taxType: "TAX007", lineAmount: 2.5 } as never);
    const after = JSON.parse(JSON.stringify(before));
    after.lineItems[3] = { ...after.lineItems[3], quantity: 0, accountCode: null, taxType: null, lineAmount: 0 };
    getInvoice
      .mockResolvedValueOnce({ body: { invoices: [before] } })
      .mockResolvedValueOnce({ body: { invoices: [after] } });
    updateInvoice.mockResolvedValue({ body: { invoices: [{}] } });

    const r = await updateXeroInvoiceQuantities("inv1", [{ lineItemID: "l-z", quantity: 0 }], false);
    expect(r.result!.verificationErrors).toEqual([]);
  });
});
