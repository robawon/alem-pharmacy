import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
};

export type StoredFileKind = "avatars" | "prescriptions";

export async function storeUploadedFile(
  file: File,
  kind: StoredFileKind,
  allowedTypes: string[],
  maxBytes: number,
) {
  if (!allowedTypes.includes(file.type)) throw new Error("Unsupported file type.");
  if (file.size <= 0 || file.size > maxBytes) throw new Error("File size is invalid or exceeds the upload limit.");

  const filename = `${randomUUID()}${MIME_EXTENSIONS[file.type]}`;
  const directory = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data", "uploads"), kind);
  await mkdir(directory, { recursive: true });
  const filepath = path.join(directory, filename);
  await writeFile(filepath, Buffer.from(await file.arrayBuffer()), { flag: "wx" });
  return { filename, filepath, url: `/api/files/${kind}/${filename}` };
}

export function getStoredFilePath(kind: StoredFileKind, filename: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|gif|pdf)$/i.test(filename)) {
    throw new Error("Invalid file name.");
  }
  return path.join(process.env.DATA_DIR || path.join(process.cwd(), "data", "uploads"), kind, filename);
}

export async function removeStoredFile(filepath: string) {
  await unlink(filepath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function loadStoredFile(filepath: string) {
  return readFile(filepath);
}

export function storedFileContentType(filename: string) {
  const extension = path.extname(filename).toLowerCase();
  return Object.entries(MIME_EXTENSIONS).find(([, ext]) => ext === extension)?.[0] ?? "application/octet-stream";
}
