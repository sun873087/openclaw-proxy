import { exec } from "node:child_process";

export function executeBash(input, cwd) {
  const timeout = input.timeout || 120000;
  return new Promise((resolve) => {
    exec(input.command, { cwd, timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.killed) {
        resolve({ output: `Command timed out after ${timeout}ms`, isError: true });
      } else if (err) {
        resolve({ output: (stdout || "") + (stderr || "") + `\nExit code: ${err.code}`, isError: true });
      } else {
        resolve({ output: stdout + (stderr ? `\n${stderr}` : ""), isError: false });
      }
    });
  });
}
