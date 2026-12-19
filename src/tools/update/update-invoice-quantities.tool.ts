import { z } from "zod";
import { updateXeroInvoiceQuantities } from "../../handlers/update-xero-invoice-quantities.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";
import { DeepLinkType, getDeepLink } from "../../helpers/get-deeplink.js";

const UpdateInvoiceQuantitiesTool = CreateXeroTool(
  "update-invoice-quantities",
  "Change only the QUANTITY of some line items on a DRAFT invoice. Every other line and every other \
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
        }),
      )
      .min(1)
      .describe("Lines whose quantity changes. Lines not listed are left as they are."),
    dryRun: z.boolean().default(true).describe("When true (default), nothing is written; the planned changes are returned."),
  },
  async ({ invoiceId, changes, dryRun }) => {
    const result = await updateXeroInvoiceQuantities(invoiceId, changes, dryRun ?? true);
    if (result.isError) {
      return { content: [{ type: "text" as const, text: `Error updating invoice quantities: ${result.error}` }] };
    }
    const r = result.result;
    const inv = r.invoice;
    const link = !r.dryRun && inv.invoiceID ? await getDeepLink(DeepLinkType.INVOICE, inv.invoiceID) : null;
    const lines = r.changes.map(
      (c) => `- ${c.description}: ${c.oldQuantity} -> ${c.newQuantity} @ ${c.unitAmount}` +
        `${c.discountRate ? ` (-${c.discountRate}%)` : ""} = ${c.oldLineAmount} -> ${c.newLineAmount}`,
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
