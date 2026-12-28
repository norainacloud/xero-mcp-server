import { z } from "zod";

import {
  ATTACHMENT_RECORD_TYPES,
  listXeroAttachments,
} from "../../handlers/xero-attachments.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";

const ListAttachmentsTool = CreateXeroTool(
  "list-attachments",
  "List the files attached to an invoice, bill, credit note or bank transaction in Xero: name, type, size and ID.",
  {
    recordType: z.enum(ATTACHMENT_RECORD_TYPES).describe("Use invoice for sales invoices and for bills."),
    recordId: z.string().uuid().describe("The Xero ID of the record."),
  },
  async ({ recordType, recordId }) => {
    const response = await listXeroAttachments(recordType, recordId);
    if (response.isError) {
      return { content: [{ type: "text" as const, text: `Error listing attachments: ${response.error}` }], isError: true };
    }
    const files = response.result.map(
      (a) => `- ${a.fileName} (${a.mimeType}, ${a.contentLength} bytes, ID ${a.attachmentID})${a.includeOnline ? " - shown online" : ""}`,
    );
    return { content: [{ type: "text" as const, text: [`Found ${files.length} attachments:`, ...files].join("\n") }] };
  },
);

export default ListAttachmentsTool;
