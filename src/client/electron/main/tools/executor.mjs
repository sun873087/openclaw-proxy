import { executeBash } from "./bash.mjs";
import { executeRead } from "./read.mjs";
import { executeWrite } from "./write.mjs";
import { executeEdit } from "./edit.mjs";
import { executeGlob } from "./glob.mjs";
import { executeGrep } from "./grep.mjs";

export async function executeTool(name, input, cwd) {
  switch (name) {
    case "Bash":
      return executeBash(input, cwd);
    case "Read":
      return executeRead(input);
    case "Write":
      return executeWrite(input);
    case "Edit":
      return executeEdit(input);
    case "Glob":
      return executeGlob(input, cwd);
    case "Grep":
      return executeGrep(input, cwd);
    case "Agent":
    case "Skill":
    case "ToolSearch":
      return { output: `Tool "${name}" is not available in CoWork IDE`, isError: true };
    default:
      return { output: `Unknown tool: ${name}`, isError: true };
  }
}
