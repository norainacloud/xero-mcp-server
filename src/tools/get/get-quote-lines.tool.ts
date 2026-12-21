import { z } from "zod";
import { getXeroQuoteLines } from "../../handlers/get-xero-quote-lines.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";

const GetQuoteLinesTool = CreateXeroTool(
  "get-quote-lines",
  "Get one quote with its line items as stored: LineItemID, description, quantity, unit price, discount, \
account, tax type, item code and line amount. list-quotes does not return line items; use this tool for them. \
Pass quoteId or quoteNumber (e.g. QU_0108).",
  {
    quoteId: z.string().optional().describe("The ID of the quote."),
    quoteNumber: z.string().optional().describe("The quote number, e.g. QU_0108. Used when quoteId is not given."),
  },
  async ({ quoteId, quoteNumber }) => {
    const result = await getXeroQuoteLines(quoteId, quoteNumber);
    if (result.isError) {
      return { content: [{ type: "text" as const, text: `Error getting quote: ${result.error}` }] };
    }
    const q = result.result;
    const header = [
      `Quote: ${q.quoteNumber} (${q.quoteID})`,
      `Contact: ${q.contact?.name} (${q.contact?.contactID})`,
      `Status: ${q.status}`,
      q.title ? `Title: ${q.title}` : null,
      q.reference ? `Reference: ${q.reference}` : null,
      `Date: ${q.dateString ?? q.date}`,
      q.expiryDateString ? `Expiry Date: ${q.expiryDateString}` : null,
      `Currency: ${q.currencyCode}`,
      `Line amount types: ${q.lineAmountTypes}`,
      `Sub total: ${q.subTotal}  Total tax: ${q.totalTax ?? 0}  Total: ${q.total}`,
    ].filter(Boolean) as string[];
    const lines = (q.lineItems ?? []).map((l) => JSON.stringify({
      lineItemID: l.lineItemID,
      description: l.description,
      quantity: l.quantity,
      unitAmount: l.unitAmount,
      discountRate: l.discountRate ?? null,
      discountAmount: l.discountAmount ?? null,
      itemCode: l.itemCode ?? null,
      accountCode: l.accountCode ?? null,
      taxType: l.taxType ?? null,
      lineAmount: l.lineAmount,
    }));
    return { content: [{ type: "text" as const, text: [...header, "Lines:", ...lines].join("\n") }] };
  },
);

export default GetQuoteLinesTool;
