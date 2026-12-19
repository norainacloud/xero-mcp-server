import { Invoice, LineItem } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";

/** Xero stores unit amounts with up to 4 decimals; without unitdp=4 they come back rounded to 2. */
const UNIT_DP = 4;

export interface QuantityChange {
  lineItemID: string;
  quantity: number;
  /** Optional: set the account on this line (e.g. a template line that had none). */
  accountCode?: string;
  /** Optional: set the tax type on this line. */
  taxType?: string;
}

export interface LineChange {
  lineItemID: string;
  description?: string;
  unitAmount?: number;
  discountRate?: number;
  oldQuantity?: number;
  newQuantity: number;
  oldLineAmount?: number;
  newLineAmount: number;
  oldAccountCode?: string;
  newAccountCode?: string;
  oldTaxType?: string;
  newTaxType?: string;
}

export interface QuantityUpdateResult {
  invoice: Invoice;
  dryRun: boolean;
  changes: LineChange[];
  oldSubTotal: number;
  newSubTotal: number;
  /** Fields of untouched lines that differ after the write (should be empty). */
  verificationErrors: string[];
}

export async function getInvoiceExact(invoiceId: string): Promise<Invoice | undefined> {
  await xeroClient.authenticate();
  const response = await xeroClient.accountingApi.getInvoice(
    xeroClient.tenantId,
    invoiceId,
    UNIT_DP,
    getClientHeaders(),
  );
  return response.body.invoices?.[0];
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Line amount the way Xero computes it for exclusive/inclusive lines: qty × unit, less discount. */
export function expectedLineAmount(line: LineItem, quantity: number): number {
  const gross = quantity * (line.unitAmount ?? 0);
  if (line.discountAmount) return round2(gross - line.discountAmount);
  if (line.discountRate) return round2(gross * (1 - line.discountRate / 100));
  return round2(gross);
}

/**
 * Copy an existing line exactly, changing only the quantity. Every field that
 * Xero would otherwise reset when omitted is sent back as it was.
 */
export function copyLine(line: LineItem, change?: QuantityChange): LineItem {
  return {
    lineItemID: line.lineItemID,
    description: line.description,
    quantity: change?.quantity ?? line.quantity,
    unitAmount: line.unitAmount,
    itemCode: line.itemCode,
    accountCode: change?.accountCode ?? line.accountCode,
    taxType: change?.taxType ?? line.taxType,
    discountRate: line.discountRate,
    discountAmount: line.discountAmount,
    tracking: line.tracking,
  };
}

export function planQuantityUpdate(invoice: Invoice, changes: QuantityChange[]) {
  const lines = invoice.lineItems ?? [];
  const byId = new Map(lines.map((l) => [l.lineItemID, l]));
  const seen = new Set<string>();
  for (const c of changes) {
    if (!byId.has(c.lineItemID)) throw new Error(`Line ${c.lineItemID} is not on invoice ${invoice.invoiceNumber}`);
    if (seen.has(c.lineItemID)) throw new Error(`Line ${c.lineItemID} appears twice in the changes`);
    if (!Number.isFinite(c.quantity) || c.quantity < 0) throw new Error(`Invalid quantity ${c.quantity} for line ${c.lineItemID}`);
    seen.add(c.lineItemID);
  }
  const wanted = new Map(changes.map((c) => [c.lineItemID, c.quantity]));
  const changeById = new Map(changes.map((c) => [c.lineItemID, c]));

  const newLines = lines.map((l) => copyLine(l, changeById.get(l.lineItemID!)));
  const lineChanges: LineChange[] = lines
    .filter((l) => wanted.has(l.lineItemID!))
    .map((l) => {
      const q = wanted.get(l.lineItemID!)!;
      return {
        lineItemID: l.lineItemID!,
        description: l.description,
        unitAmount: l.unitAmount,
        discountRate: l.discountRate,
        oldQuantity: l.quantity,
        newQuantity: q,
        oldLineAmount: l.lineAmount,
        newLineAmount: expectedLineAmount(l, q),
        oldAccountCode: l.accountCode,
        newAccountCode: changeById.get(l.lineItemID!)!.accountCode ?? l.accountCode,
        oldTaxType: l.taxType,
        newTaxType: changeById.get(l.lineItemID!)!.taxType ?? l.taxType,
      };
    });

  const oldSubTotal = round2(lines.reduce((s, l) => s + (l.lineAmount ?? 0), 0));
  const newSubTotal = round2(
    lines.reduce((s, l) => s + (wanted.has(l.lineItemID!) ? expectedLineAmount(l, wanted.get(l.lineItemID!)!) : (l.lineAmount ?? 0)), 0),
  );
  return { newLines, lineChanges, oldSubTotal, newSubTotal };
}

/** Compare every field we promised not to touch. */
export function verifyAfterWrite(before: Invoice, after: Invoice, changes: QuantityChange[]): string[] {
  const errors: string[] = [];
  const wanted = new Map(changes.map((c) => [c.lineItemID, c.quantity]));
  const changeById = new Map(changes.map((c) => [c.lineItemID, c]));
  const afterById = new Map((after.lineItems ?? []).map((l) => [l.lineItemID, l]));
  if ((after.lineItems ?? []).length !== (before.lineItems ?? []).length) {
    errors.push(`line count changed: ${(before.lineItems ?? []).length} -> ${(after.lineItems ?? []).length}`);
  }
  for (const b of before.lineItems ?? []) {
    const a = afterById.get(b.lineItemID);
    if (!a) { errors.push(`line ${b.lineItemID} (${b.description}) is missing`); continue; }
    const fields: (keyof LineItem)[] = ["description", "unitAmount", "accountCode", "taxType", "itemCode", "discountRate", "discountAmount"];
    const c = changeById.get(b.lineItemID!);
    const expected: Partial<LineItem> = { ...b };
    if (c?.accountCode !== undefined) expected.accountCode = c.accountCode;
    if (c?.taxType !== undefined) expected.taxType = c.taxType;
    for (const f of fields) {
      if ((a[f] ?? null) !== (expected[f] ?? null)) {
        errors.push(`line "${b.description}": ${String(f)} expected ${expected[f]}, got ${a[f]}`);
      }
    }
    const q = wanted.has(b.lineItemID!) ? wanted.get(b.lineItemID!) : b.quantity;
    if (a.quantity !== q) errors.push(`line "${b.description}": quantity is ${a.quantity}, expected ${q}`);
  }
  return errors;
}

/**
 * Change only the quantities of some lines on a DRAFT invoice. All other lines
 * and fields (exact unit price, discount, account, tax, tracking) are sent back
 * unchanged. With dryRun nothing is written.
 */
export async function updateXeroInvoiceQuantities(
  invoiceId: string,
  changes: QuantityChange[],
  dryRun: boolean,
): Promise<XeroClientResponse<QuantityUpdateResult>> {
  try {
    const before = await getInvoiceExact(invoiceId);
    if (!before) throw new Error(`Invoice ${invoiceId} not found`);
    if (before.status !== Invoice.StatusEnum.DRAFT) {
      return { result: null, isError: true, error: `Invoice ${before.invoiceNumber} is ${before.status}, not DRAFT` };
    }

    const plan = planQuantityUpdate(before, changes);
    if (dryRun) {
      return {
        result: { invoice: before, dryRun: true, changes: plan.lineChanges, oldSubTotal: plan.oldSubTotal,
                  newSubTotal: plan.newSubTotal, verificationErrors: [] },
        isError: false, error: null,
      };
    }

    await xeroClient.accountingApi.updateInvoice(
      xeroClient.tenantId,
      invoiceId,
      { invoices: [{ lineItems: plan.newLines }] },
      UNIT_DP,
      undefined,
      getClientHeaders(),
    );

    const after = await getInvoiceExact(invoiceId);
    if (!after) throw new Error("Invoice could not be read back after the update");
    return {
      result: { invoice: after, dryRun: false, changes: plan.lineChanges, oldSubTotal: plan.oldSubTotal,
                newSubTotal: after.subTotal ?? plan.newSubTotal, verificationErrors: verifyAfterWrite(before, after, changes) },
      isError: false, error: null,
    };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}

/** Read a single invoice with exact (4-decimal) unit amounts and line IDs. */
export async function getXeroInvoiceLines(invoiceId: string): Promise<XeroClientResponse<Invoice>> {
  try {
    const invoice = await getInvoiceExact(invoiceId);
    if (!invoice) throw new Error(`Invoice ${invoiceId} not found`);
    return { result: invoice, isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}
