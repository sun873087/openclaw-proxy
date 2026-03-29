import { readFileSync, writeFileSync } from "node:fs";

export function executeEdit(input) {
  try {
    const content = readFileSync(input.file_path, "utf8");
    if (input.replace_all) {
      if (!content.includes(input.old_string)) {
        return { output: `old_string not found in ${input.file_path}`, isError: true };
      }
      const updated = content.replaceAll(input.old_string, input.new_string);
      writeFileSync(input.file_path, updated);
      const count = (content.split(input.old_string).length - 1);
      return { output: `Replaced ${count} occurrence(s) in ${input.file_path}`, isError: false };
    }
    const idx = content.indexOf(input.old_string);
    if (idx === -1) {
      return { output: `old_string not found in ${input.file_path}`, isError: true };
    }
    const secondIdx = content.indexOf(input.old_string, idx + 1);
    if (secondIdx !== -1) {
      return { output: `old_string is not unique in ${input.file_path} (found multiple occurrences)`, isError: true };
    }
    const updated = content.replace(input.old_string, input.new_string);
    writeFileSync(input.file_path, updated);
    return { output: `Edited ${input.file_path}`, isError: false };
  } catch (err) {
    return { output: err.message, isError: true };
  }
}
