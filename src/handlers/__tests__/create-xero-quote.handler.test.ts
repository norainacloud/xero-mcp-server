import { describe, expect, it, vi } from "vitest";

const createQuotes = vi.fn();

vi.mock("../../clients/xero-client.js", () => ({
  xeroClient: {
    tenantId: "tenant",
    authenticate: vi.fn(),
    accountingApi: { createQuotes },
  },
}));

const { createXeroQuote } = await import("../create-xero-quote.handler.js");

const line = {
  description: "vCPU Replicated, 1yr All Upfront",
  quantity: 476,
  unitAmount: 132,
  accountCode: "222",
  taxType: "TAX007",
};

describe("createXeroQuote", () => {
  it("sends itemCode on lines that have one and leaves it out on the rest", async () => {
    createQuotes.mockResolvedValue({ body: { quotes: [{ quoteID: "q1" }] } });

    const response = await createXeroQuote("c1", [
      { ...line, itemCode: "VCPU-R-1yrAU" },
      { ...line, description: "Monthly bandwidth GB" },
    ]);

    expect(response.isError).toBe(false);
    const sent = createQuotes.mock.calls[0][1].quotes[0];
    expect(sent.lineItems[0]).toMatchObject({ itemCode: "VCPU-R-1yrAU", unitAmount: 132 });
    expect(sent.lineItems[1].itemCode).toBeUndefined();
  });

  it("uses the given expiry date, or 7 days from today when none is given", async () => {
    createQuotes.mockResolvedValue({ body: { quotes: [{ quoteID: "q1" }] } });

    await createXeroQuote("c1", [line], undefined, undefined, undefined, undefined, undefined, "2026-12-31");
    expect(createQuotes.mock.calls.at(-1)[1].quotes[0].expiryDate).toBe("2026-12-31");

    await createXeroQuote("c1", [line]);
    const expected = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    expect(createQuotes.mock.calls.at(-1)[1].quotes[0].expiryDate).toBe(expected);
  });
});
