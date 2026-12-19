import { z } from "zod";
import { getXeroInvoiceLines } from "../../handlers/update-xero-invoice-quantities.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";

const GetInvoiceLinesTool = CreateXeroTool(
  "get-invoice-lines",
  "Get one invoice with its line items exactly as stored: LineItemID, description, quantity, unit price \
with 4 decimals, discount, account, tax type, item code and line amount. Use it before update-invoice-quantities.",
  {
    invoiceId: z.string().describe("The ID of the invoice."),
  },
  async ({ invoiceId }) => {
    const result = await getXeroInvoiceLines(invoiceId);
    if (result.isError) {
      return { content: [{ type: "text" as const, text: `Error getting invoice: ${result.error}` }] };
    }
    const inv = result.result;
    const header = [
      `Invoice: ${inv.invoiceNumber} (${inv.invoiceID})`,
      `Contact: ${inv.contact?.name} (${inv.contact?.contactID})`,
      `Status: ${inv.status}`,
      `Date: ${inv.date}`,
      `Currency: ${inv.currencyCode}`,
      `Line amount types: ${inv.lineAmountTypes}`,
      `Sub total: ${inv.subTotal}  Total: ${inv.total}`,
    ];
    const lines = (inv.lineItems ?? []).map((l) => JSON.stringify({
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

export default GetInvoiceLinesTool;
