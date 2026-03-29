import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
export const DATA_DIR = join(PROJECT_ROOT, "data");
export const CA_KEY_PATH = join(DATA_DIR, "ca-key.pem");
export const CA_CERT_PATH = join(DATA_DIR, "ca-cert.pem");
export const DEFAULT_CONFIG_PATH = join(DATA_DIR, "auth-config.json");

// ANSI colors
export const R = "\x1b[31m";
export const G = "\x1b[32m";
export const Y = "\x1b[33m";
export const C = "\x1b[36m";
export const D = "\x1b[2m";
export const B = "\x1b[1m";
export const X = "\x1b[0m";
