import { readFileSync } from "node:fs";
import { extname } from "node:path";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const MEDIA_TYPES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
};

export function executeRead(input) {
  try {
    const ext = extname(input.file_path).toLowerCase();

    // Image files → return as base64 for Claude vision
    if (IMAGE_EXTS.has(ext)) {
      const data = readFileSync(input.file_path);
      return {
        output: data.toString("base64"),
        isError: false,
        isImage: true,
        mediaType: MEDIA_TYPES[ext] || "image/png",
      };
    }

    // Text files
    const content = readFileSync(input.file_path, "utf8");
    const lines = content.split("\n");
    const offset = (input.offset || 1) - 1;
    const limit = input.limit || 2000;
    const slice = lines.slice(offset, offset + limit);
    const numbered = slice.map((line, i) => `${String(offset + i + 1).padStart(6)}  ${line}`).join("\n");
    return { output: numbered, isError: false };
  } catch (err) {
    return { output: err.message, isError: true };
  }
}
