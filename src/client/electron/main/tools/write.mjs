import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function executeWrite(input) {
  try {
    mkdirSync(dirname(input.file_path), { recursive: true });
    writeFileSync(input.file_path, input.content);
    return { output: `File written: ${input.file_path}`, isError: false };
  } catch (err) {
    return { output: err.message, isError: true };
  }
}
