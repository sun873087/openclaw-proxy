import fg from "fast-glob";

export async function executeGlob(input, cwd) {
  try {
    const entries = await fg(input.pattern, {
      cwd: input.path || cwd,
      dot: false,
      onlyFiles: true,
      stats: true,
    });
    entries.sort((a, b) => (b.stats?.mtimeMs || 0) - (a.stats?.mtimeMs || 0));
    const paths = entries.map((e) => e.path).join("\n");
    return { output: paths || "(no matches)", isError: false };
  } catch (err) {
    return { output: err.message, isError: true };
  }
}
