import { z } from "zod";
import { updateXeroInvoiceQuantities } from "../../handlers/update-xero-invoice-quantities.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";
import { DeepLinkType, getDeepLink } from "../../helpers/get-deeplink.js";

const UpdateInvoiceQuantitiesTool = CreateXeroTool(
  "update-invoice-quantities",
  "Change the QUANTITY (and, only when given, the account code and tax type) of some line items on a DRAFT invoice, \
and optionally append new lines (addLines). Every other line and every other \
field (exact 4-decimal unit price, discount, account, tax type, item code, tracking) is kept exactly as it is. \
Use get-invoice-lines first to get the lineItemID of each line. \
Run with dryRun=true first and show the user the changes; only write after they confirm. \
After writing, the invoice is read back and any field that changed unexpectedly is reported.",
  {
    invoiceId: z.string().describe("The ID of the draft invoice."),
    changes: z
      .array(
        z.object({
          lineItemID: z.string().describe("LineItemID from get-invoice-lines"),
          quantity: z.number().min(0).describe("New quantity for that line"),
          accountCode: z.string().optional().describe("Optional: account code to set on this line \
(e.g. a template line with no account). Leave out to keep the current one."),
          taxType: z.string().optional().describe("Optional: tax type to set on this line. Leave out to keep the current one."),
        }),
      )
      .default([])
      .describe("Lines whose quantity changes. Lines not listed are left as they are."),
    addLines: z
      .array(
        z.object({
          description: z.string(),
          quantity: z.number().min(0),
          unitAmount: z.number().describe("Unit price, up to 4 decimals"),
          accountCode: z.string(),
          taxType: z.string(),
          itemCode: z.string().optional(),
          discountRate: z.number().min(0).max(100).optional(),
        }),
      )
      .default([])
      .describe("New lines appended at the end of the invoice. Existing lines are never removed."),
    dryRun: z.boolean().default(true).describe("When true (default), nothing is written; the planned changes are returned."),
  },
  async ({ invoiceId, changes, addLines, dryRun }) => {
    const result = await updateXeroInvoiceQuantities(invoiceId, changes ?? [], dryRun ?? true, addLines ?? []);
    if (result.isError) {
      return { content: [{ type: "text" as const, text: `Error updating invoice quantities: ${result.error}` }] };
    }
    const r = result.result;
    const inv = r.invoice;
    const link = !r.dryRun && inv.invoiceID ? await getDeepLink(DeepLinkType.INVOICE, inv.invoiceID) : null;
    const lines = r.changes.map(
      (c) => `- ${c.description}: ${c.oldQuantity} -> ${c.newQuantity} @ ${c.unitAmount}` +
        `${c.discountRate ? ` (-${c.discountRate}%)` : ""} = ${c.oldLineAmount} -> ${c.newLineAmount}` +
        (c.newAccountCode !== c.oldAccountCode ? `; account ${c.oldAccountCode ?? "none"} -> ${c.newAccountCode}` : "") +
        (c.newTaxType !== c.oldTaxType ? `; tax ${c.oldTaxType ?? "none"} -> ${c.newTaxType}` : ""),
    );
    return {
      content: [
        {
          type: "text" as const,
          text: [
            r.dryRun ? "DRY RUN - nothing was written." : "Invoice quantities updated.",
            `Invoice: ${inv.invoiceNumber} (${inv.invoiceID}) ${inv.contact?.name ?? ""}`,
            `Status: ${inv.status}`,
            ...lines,
            ...r.added.map((a) => `+ NEW ${a.itemCode ? `[${a.itemCode}] ` : ""}${a.description}: ${a.quantity} @ ${a.unitAmount}` +
              `${a.discountRate ? ` (-${a.discountRate}%)` : ""} = ${a.lineAmount} (account ${a.accountCode}, tax ${a.taxType})`),
            `Sub total: ${r.oldSubTotal} -> ${r.newSubTotal}`,
            r.dryRun ? null : r.verificationErrors.length
              ? `VERIFICATION FAILED:\n${r.verificationErrors.map((e) => `  ${e}`).join("\n")}`
              : "Verified: all other lines and fields unchanged.",
            link ? `Link to view: ${link}` : null,
          ].filter(Boolean).join("\n"),
        },
      ],
    };
  },
);

export default UpdateInvoiceQuantitiesTool;
