import { z } from "zod";

import {
  addXeroAttachment,
  ATTACHMENT_RECORD_TYPES,
} from "../../handlers/xero-attachments.handler.js";
import { MAX_PARTS } from "../../helpers/attachment-file.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";

const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });

const AddAttachmentTool = CreateXeroTool(
  "add-attachment",
  "Attach a file (PDF, image, Office, CSV, text; up to 10 MB) to an invoice, bill, credit note or bank transaction \
that already exists in Xero, in any status. Give the file in one of two ways. \
1) content + sha256: the file as base64. For a file over 48,000 bytes, split the BYTES into parts of at most 48,000 bytes \
(a multiple of 3), encode each part on its own and call once per part with part and parts; the file is attached when the last \
part arrives. sha256 is of the whole original file, and nothing is attached if it does not match. \
2) filePath: a file on the computer that runs this server, inside the folder set in XERO_ATTACHMENTS_DIR. \
An existing attachment is never overwritten.",
  {
    recordType: z.enum(ATTACHMENT_RECORD_TYPES).describe("What to attach to. Use invoice for sales invoices and for bills."),
    recordId: z.string().uuid().describe("The Xero ID of the record, e.g. from create-invoice or list-invoices."),
    fileName: z.string().describe("Name the attachment gets in Xero, with its extension, e.g. invoice-123.pdf"),
    content: z.string().max(100_000).optional().describe("The file, or one part of it, as base64."),
    sha256: z.string().optional().describe("Hex SHA-256 of the whole file. Required with content."),
    part: z.number().int().min(1).max(MAX_PARTS).default(1).describe("Which part this is, from 1."),
    parts: z.number().int().min(1).max(MAX_PARTS).default(1).describe("How many parts the file has."),
    filePath: z.string().optional().describe("Path of a file inside XERO_ATTACHMENTS_DIR, instead of content."),
    includeOnline: z.boolean().default(false).describe("Show the file to the customer on the online invoice. \
Sales invoices and credit notes only. Set it only when the user asks for it."),
  },
  async ({ recordType, recordId, fileName, content, sha256, part, parts, filePath, includeOnline }) => {
    if ((content === undefined) === (filePath === undefined)) {
      return reply("Error adding attachment: give either content or filePath", true);
    }
    if (content !== undefined && !sha256) {
      return reply("Error adding attachment: sha256 is required with content", true);
    }
    const response = await addXeroAttachment({
      recordType,
      recordId,
      fileName,
      includeOnline,
      source: filePath !== undefined ? { filePath } : { content: content!, sha256: sha256!, part, parts },
    });
    if (response.isError) return reply(`Error adding attachment: ${response.error}`, true);

    const result = response.result;
    if (result.status === "incomplete") {
      return reply(`Part ${part} of ${parts} received. Nothing attached yet. Missing parts: ${result.missing.join(", ")}`);
    }
    const { attachment } = result;
    return reply(
      [
        result.status === "attached" ? "File attached:" : "A file with this name and size is already attached; nothing changed:",
        `Name: ${attachment.fileName}`,
        `ID: ${attachment.attachmentID}`,
        `Size: ${attachment.contentLength} bytes`,
        `Record: ${recordType} ${recordId}`,
      ].join("\n"),
    );
  },
);

export default AddAttachmentTool;
