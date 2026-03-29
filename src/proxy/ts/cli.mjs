import { DEFAULT_CONFIG_PATH } from "./constants.mjs";

export function parseArgs(argv) {
  const args = {
    mode: "observe", // observe | learn | inject
    port: 8888,
    config: DEFAULT_CONFIG_PATH,
  };
  for (let i = 2; i < argv.length; i++) {
    switch (argv[i]) {
      case "--learn":
        args.mode = "learn";
        break;
      case "--inject":
        args.mode = "inject";
        break;
      case "--observe":
        args.mode = "observe";
        break;
      case "--port":
        args.port = parseInt(argv[++i], 10);
        break;
      case "--config":
        args.config = argv[++i];
        break;
    }
  }
  return args;
}

export const ARGS = parseArgs(process.argv);
