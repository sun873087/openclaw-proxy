import { execSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  mkdirSync,
} from "node:fs";
import crypto from "node:crypto";
import { join } from "node:path";
import { CA_KEY_PATH, CA_CERT_PATH, DATA_DIR, G, Y, D, B, X } from "./constants.mjs";

let caKey, caCert;

/** @type {Map<string, {key: Buffer, cert: Buffer}>} */
const certCache = new Map();

export function setupCA() {
  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }

  if (existsSync(CA_KEY_PATH) && existsSync(CA_CERT_PATH)) {
    console.log(`${G}✓ 載入現有 CA 憑證${X}`);
    caKey = readFileSync(CA_KEY_PATH);
    caCert = readFileSync(CA_CERT_PATH);
    return;
  }

  console.log(`${Y}⏳ 首次啟動，生成自簽 CA 憑證...${X}`);

  execSync(`openssl genrsa -out "${CA_KEY_PATH}" 2048 2>/dev/null`);
  execSync(
    `openssl req -new -x509 -key "${CA_KEY_PATH}" -out "${CA_CERT_PATH}" ` +
      `-days 3650 -subj "/CN=MITM Proxy CA (Education PoC)/O=Security Research" 2>/dev/null`
  );

  caKey = readFileSync(CA_KEY_PATH);
  caCert = readFileSync(CA_CERT_PATH);

  console.log(`${G}✓ CA 憑證已生成${X}`);
  console.log(`\n${Y}${B}📌 安裝 CA 憑證的方式：${X}`);
  console.log(`${D}  方式 A - Node.js 環境變數（推薦）：${X}`);
  console.log(`${D}    NODE_EXTRA_CA_CERTS=${CA_CERT_PATH}${X}`);
  console.log(`${D}  方式 B - macOS 系統 Keychain：${X}`);
  console.log(
    `${D}    sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ${CA_CERT_PATH}${X}`
  );
  console.log();
}

export function generateCertForDomain(hostname) {
  if (certCache.has(hostname)) {
    return certCache.get(hostname);
  }

  const id = crypto.randomUUID();
  const keyPath = join(DATA_DIR, `.tmp-key-${id}.pem`);
  const csrPath = join(DATA_DIR, `.tmp-csr-${id}.pem`);
  const certPath = join(DATA_DIR, `.tmp-cert-${id}.pem`);
  const extPath = join(DATA_DIR, `.tmp-ext-${id}.cnf`);

  const extContent = [
    "authorityKeyIdentifier=keyid,issuer",
    "basicConstraints=CA:FALSE",
    "keyUsage=digitalSignature,keyEncipherment",
    "subjectAltName=DNS:" + hostname,
  ].join("\n");
  writeFileSync(extPath, extContent);

  try {
    execSync(`openssl genrsa -out "${keyPath}" 2048 2>/dev/null`);
    execSync(
      `openssl req -new -key "${keyPath}" -out "${csrPath}" ` +
        `-subj "/CN=${hostname}" 2>/dev/null`
    );
    execSync(
      `openssl x509 -req -in "${csrPath}" -CA "${CA_CERT_PATH}" -CAkey "${CA_KEY_PATH}" ` +
        `-CAcreateserial -out "${certPath}" -days 365 -extfile "${extPath}" 2>/dev/null`
    );

    const result = {
      key: readFileSync(keyPath),
      cert: readFileSync(certPath),
    };
    certCache.set(hostname, result);
    return result;
  } finally {
    for (const f of [keyPath, csrPath, certPath, extPath]) {
      try {
        unlinkSync(f);
      } catch {}
    }
  }
}

export function getCaCert() {
  return caCert;
}
