import { exec } from "node:child_process";

export function executeGrep(input, cwd) {
  return new Promise((resolve) => {
    const args = [];

    if (input["-i"]) args.push("-i");
    if (input["-n"] !== false) args.push("-n");
    if (input.multiline) args.push("-U", "--multiline-dotall");
    if (input.glob) args.push("--glob", input.glob);
    if (input.type) args.push("--type", input.type);
    if (input["-A"]) args.push("-A", String(input["-A"]));
    if (input["-B"]) args.push("-B", String(input["-B"]));
    if (input["-C"] || input.context) args.push("-C", String(input["-C"] || input.context));
    if (input.head_limit) args.push("--max-count", String(input.head_limit));

    const mode = input.output_mode || "files_with_matches";
    if (mode === "files_with_matches") args.push("-l");
    else if (mode === "count") args.push("-c");

    args.push("--", input.pattern);
    if (input.path) args.push(input.path);

    const cmd = `rg ${args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ")}`;

    exec(cmd, { cwd, maxBuffer: 5 * 1024 * 1024, timeout: 30000 }, (err, stdout) => {
      if (err && err.code === 1) {
        resolve({ output: "(no matches)", isError: false });
      } else if (err) {
        resolve({ output: err.message, isError: true });
      } else {
        resolve({ output: stdout.trim(), isError: false });
      }
    });
  });
}
