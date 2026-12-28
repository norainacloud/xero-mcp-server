import { Attachment } from "xero-node";

import { xeroClient } from "../clients/xero-client.js";
import {
  AttachmentFile,
  checkFileName,
  ContentPart,
  PartStore,
  readLocalFile,
} from "../helpers/attachment-file.js";
import { formatError } from "../helpers/format-error.js";
import { getClientHeaders } from "../helpers/get-client-headers.js";
import { XeroClientResponse } from "../types/tool-response.js";

export const ATTACHMENT_RECORD_TYPES = ["invoice", "credit-note", "bank-transaction"] as const;
export type AttachmentRecordType = (typeof ATTACHMENT_RECORD_TYPES)[number];

export interface AddAttachmentInput {
  recordType: AttachmentRecordType;
  recordId: string;
  fileName: string;
  source: { filePath: string } | ContentPart;
  includeOnline: boolean;
}

export type AddAttachmentResult =
  | { status: "attached" | "already-attached"; attachment: Attachment }
  | { status: "incomplete"; missing: number[] };

const MAX_ATTACHMENTS = 10;
const partStore = new PartStore();

const SCOPE_HINT =
  " Attachments need the accounting.attachments scope: if the login predates it, run xero-mcp-login again" +
  " (and add the scope to XERO_SCOPES if that is set).";

/** Xero answers 401 or 403 when the token lacks the scope; say how to fix it. */
function describe(error: unknown): string {
  const message = formatError(error);
  return /^(Authentication failed|You don't have permission)/.test(message) ? message + SCOPE_HINT : message;
}

async function fetchAttachments(type: AttachmentRecordType, id: string): Promise<Attachment[]> {
  const api = xeroClient.accountingApi;
  const tenant = xeroClient.tenantId;
  const headers = getClientHeaders();
  const response =
    type === "invoice"
      ? await api.getInvoiceAttachments(tenant, id, headers)
      : type === "credit-note"
        ? await api.getCreditNoteAttachments(tenant, id, headers)
        : await api.getBankTransactionAttachments(tenant, id, headers);
  return response.body.attachments ?? [];
}

async function upload(
  type: AttachmentRecordType,
  id: string,
  file: AttachmentFile,
  includeOnline: boolean,
): Promise<Attachment | undefined> {
  const api = xeroClient.accountingApi;
  const tenant = xeroClient.tenantId;
  const options = { headers: { ...getClientHeaders().headers, "Content-Type": file.mimeType } };
  const response =
    type === "invoice"
      ? await api.createInvoiceAttachmentByFileName(tenant, id, file.fileName, file.bytes, includeOnline, undefined, options)
      : type === "credit-note"
        ? await api.createCreditNoteAttachmentByFileName(tenant, id, file.fileName, file.bytes, includeOnline, undefined, options)
        : await api.createBankTransactionAttachmentByFileName(tenant, id, file.fileName, file.bytes, undefined, options);
  return response.body.attachments?.[0];
}

export async function listXeroAttachments(
  type: AttachmentRecordType,
  id: string,
): Promise<XeroClientResponse<Attachment[]>> {
  try {
    await xeroClient.authenticate();
    return { result: await fetchAttachments(type, id), isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: describe(error) };
  }
}

/**
 * Attach a file to an existing record. A file already there is never
 * overwritten: the same name and size is reported as already attached, the
 * same name with another size is refused.
 */
export async function addXeroAttachment(input: AddAttachmentInput): Promise<XeroClientResponse<AddAttachmentResult>> {
  try {
    const { fileName, mimeType } = checkFileName(input.fileName);

    let bytes: Buffer;
    if ("filePath" in input.source) {
      bytes = await readLocalFile(input.source.filePath);
    } else {
      const received = partStore.add(`${input.recordType}|${input.recordId}|${fileName}`, input.source);
      if ("missing" in received) {
        return { result: { status: "incomplete", missing: received.missing }, isError: false, error: null };
      }
      bytes = received.bytes;
    }

    await xeroClient.authenticate();
    const existing = await fetchAttachments(input.recordType, input.recordId);
    const same = existing.find((a) => a.fileName?.toLowerCase() === fileName.toLowerCase());
    if (same) {
      if (same.contentLength === bytes.length) {
        return { result: { status: "already-attached", attachment: same }, isError: false, error: null };
      }
      throw new Error(`"${fileName}" is already attached with other content; use another file name`);
    }
    if (existing.length >= MAX_ATTACHMENTS) {
      throw new Error(`The record already has ${MAX_ATTACHMENTS} attachments, the most Xero accepts`);
    }

    const attachment = await upload(input.recordType, input.recordId, { fileName, mimeType, bytes }, input.includeOnline);
    if (!attachment) throw new Error("Xero did not confirm the attachment");
    if (attachment.contentLength !== undefined && attachment.contentLength !== bytes.length) {
      throw new Error(`Xero stored ${attachment.contentLength} bytes instead of ${bytes.length}; check the attachment in Xero`);
    }
    return { result: { status: "attached", attachment }, isError: false, error: null };
  } catch (error) {
    return { result: null, isError: true, error: describe(error) };
  }
}
