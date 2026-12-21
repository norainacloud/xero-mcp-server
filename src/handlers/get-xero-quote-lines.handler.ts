import { Quote } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";

async function findQuoteIdByNumber(quoteNumber: string): Promise<string | undefined> {
  const response = await xeroClient.accountingApi.getQuotes(
    xeroClient.tenantId,
    undefined, // ifModifiedSince
    undefined, // dateFrom
    undefined, // dateTo
    undefined, // expiryDateFrom
    undefined, // expiryDateTo
    undefined, // contactID
    undefined, // status
    1, // page
    undefined, // order
    quoteNumber,
    getClientHeaders(),
  );
  return response.body.quotes?.find((q) => q.quoteNumber === quoteNumber)?.quoteID
    ?? response.body.quotes?.[0]?.quoteID;
}

/**
 * Get one quote with its line items. The list endpoint (getQuotes) does not
 * return line items, so this fetches the single quote by ID.
 */
export async function getXeroQuoteLines(
  quoteId?: string,
  quoteNumber?: string,
): Promise<XeroClientResponse<Quote>> {
  try {
    if (!quoteId && !quoteNumber) throw new Error("Provide quoteId or quoteNumber");
    await xeroClient.authenticate();
    const id = quoteId ?? (await findQuoteIdByNumber(quoteNumber!));
    if (!id) throw new Error(`Quote ${quoteNumber} not found`);
    const response = await xeroClient.accountingApi.getQuote(
      xeroClient.tenantId,
      id,
      getClientHeaders(),
    );
    const quote = response.body.quotes?.[0];
    if (!quote) throw new Error(`Quote ${id} not found`);
    return { result: quote, isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: formatError(error) };
  }
}
