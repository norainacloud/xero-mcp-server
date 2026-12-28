import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Where the bytes of an attachment come from.
 *
 *  - filePath: a file on the machine that runs this server. Only files inside
 *    XERO_ATTACHMENTS_DIR are read, so a tool call can never make the server
 *    upload an arbitrary local file (its own token file included).
 *  - content: the file as base64, whole or in parts, for callers that have the
 *    file somewhere else. The SHA-256 of the whole file is mandatory: base64
 *    that went through a model can arrive altered, and a damaged PDF must not
 *    reach the accounts.
 */

/** Xero takes attachments of up to 10 MB. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_PARTS = 300;
const PART_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING_UPLOADS = 5;

/** File types that make sense as accounting documents, with the type sent to Xero. */
const MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  xml: "application/xml",
  eml: "message/rfc822",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export interface AttachmentFile {
  fileName: string;
  mimeType: string;
  bytes: Buffer;
}

export interface ContentPart {
  content: string;
  sha256: string;
  part: number;
  parts: number;
}

export const sha256Hex = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

export function checkFileName(name: string): { fileName: string; mimeType: string } {
  const fileName = name.trim();
  // eslint-disable-next-line no-control-regex
  if (!fileName || fileName.length > 200 || /[\u0000-\u001f<>:"/\\|?*]/.test(fileName)) {
    throw new Error(
      'fileName must be a plain file name of up to 200 characters, without folders or any of < > : " / \\ | ? *',
    );
  }
  const mimeType = MIME_TYPES[path.extname(fileName).slice(1).toLowerCase()];
  if (!mimeType) {
    throw new Error(`File type not accepted. Use one of: ${Object.keys(MIME_TYPES).join(", ")}`);
  }
  return { fileName, mimeType };
}

function checkSize(size: number): void {
  if (size === 0) throw new Error("The file is empty");
  if (size > MAX_FILE_BYTES) throw new Error("The file is over 10 MB, the most Xero accepts");
}

/** Reads a file inside XERO_ATTACHMENTS_DIR. Links are resolved before the check. */
export async function readLocalFile(
  filePath: string,
  baseDir: string | undefined = process.env.XERO_ATTACHMENTS_DIR,
): Promise<Buffer> {
  if (!baseDir) {
    throw new Error(
      "filePath is disabled: set XERO_ATTACHMENTS_DIR to the folder files may be attached from, or send the file as content",
    );
  }
  const base = await fs.realpath(baseDir).catch(() => {
    throw new Error("The folder in XERO_ATTACHMENTS_DIR does not exist");
  });
  const file = await fs.realpath(path.resolve(base, filePath)).catch(() => {
    throw new Error("File not found in XERO_ATTACHMENTS_DIR");
  });
  const relative = path.relative(base, file);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("The file is outside XERO_ATTACHMENTS_DIR");
  }
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error("filePath is not a file");
  checkSize(stat.size);
  return fs.readFile(file);
}

function decodeBase64(content: string): Buffer {
  const clean = content.replace(/\s+/g, "");
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error("content is not valid base64");
  }
  return Buffer.from(clean, "base64");
}

interface PendingUpload {
  parts: (Buffer | undefined)[];
  touched: number;
}

/**
 * Collects the parts of a file in memory until all have arrived. An upload is
 * identified by the target and the SHA-256 of the whole file; parts can come in
 * any order and be sent again. Nothing reaches Xero until the file is complete
 * and its hash matches.
 */
export class PartStore {
  private readonly pending = new Map<string, PendingUpload>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Returns the whole file once complete, or the parts still missing. */
  add(target: string, input: ContentPart): { bytes: Buffer } | { missing: number[] } {
    const sha256 = input.sha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("sha256 must be the 64-character hex SHA-256 of the whole file");
    if (input.part > input.parts) throw new Error("part cannot be greater than parts");

    for (const [key, upload] of this.pending) {
      if (this.now() - upload.touched > PART_TTL_MS) this.pending.delete(key);
    }

    const chunk = decodeBase64(input.content);
    const key = `${target}|${sha256}|${input.parts}`;
    let upload = this.pending.get(key);
    if (!upload) {
      if (this.pending.size >= MAX_PENDING_UPLOADS) {
        throw new Error("Too many unfinished uploads; finish one first or wait 30 minutes");
      }
      upload = { parts: new Array<Buffer | undefined>(input.parts).fill(undefined), touched: 0 };
      this.pending.set(key, upload);
    }
    upload.parts[input.part - 1] = chunk;
    upload.touched = this.now();

    const size = upload.parts.reduce((sum, p) => sum + (p?.length ?? 0), 0);
    if (size > MAX_FILE_BYTES) {
      this.pending.delete(key);
      checkSize(size);
    }

    const missing = upload.parts.flatMap((p, i) => (p ? [] : [i + 1]));
    if (missing.length > 0) return { missing };

    this.pending.delete(key);
    const bytes = Buffer.concat(upload.parts as Buffer[]);
    const actual = sha256Hex(bytes);
    if (actual !== sha256) {
      throw new Error(
        `The file arrived damaged: its SHA-256 is ${actual}, not ${sha256}. Nothing was attached; send every part again`,
      );
    }
    checkSize(bytes.length);
    return { bytes };
  }
}
