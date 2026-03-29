import subprocess
import uuid
from pathlib import Path

from .constants import CA_KEY_PATH, CA_CERT_PATH, DATA_DIR, G, Y, D, B, X

_ca_key = None
_ca_cert = None
_cert_cache: dict[str, tuple[bytes, bytes]] = {}


def setup_ca():
    global _ca_key, _ca_cert

    DATA_DIR.mkdir(parents=True, exist_ok=True)

    if CA_KEY_PATH.exists() and CA_CERT_PATH.exists():
        print(f"{G}✓ 載入現有 CA 憑證{X}")
        _ca_key = CA_KEY_PATH.read_bytes()
        _ca_cert = CA_CERT_PATH.read_bytes()
        return

    print(f"{Y}⏳ 首次啟動，生成自簽 CA 憑證...{X}")

    subprocess.run(
        ["openssl", "genrsa", "-out", str(CA_KEY_PATH), "2048"],
        capture_output=True, check=True,
    )
    subprocess.run(
        [
            "openssl", "req", "-new", "-x509",
            "-key", str(CA_KEY_PATH),
            "-out", str(CA_CERT_PATH),
            "-days", "3650",
            "-subj", "/CN=MITM Proxy CA (Education PoC)/O=Security Research",
        ],
        capture_output=True, check=True,
    )

    _ca_key = CA_KEY_PATH.read_bytes()
    _ca_cert = CA_CERT_PATH.read_bytes()

    print(f"{G}✓ CA 憑證已生成{X}")
    print(f"\n{Y}{B}📌 安裝 CA 憑證的方式：{X}")
    print(f"{D}  方式 A - Node.js 環境變數（推薦）：{X}")
    print(f"{D}    NODE_EXTRA_CA_CERTS={CA_CERT_PATH}{X}")
    print(f"{D}  方式 B - macOS 系統 Keychain：{X}")
    print(f"{D}    sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain {CA_CERT_PATH}{X}")
    print()


def generate_cert_for_domain(hostname):
    if hostname in _cert_cache:
        return _cert_cache[hostname]

    uid = uuid.uuid4().hex
    key_path = DATA_DIR / f".tmp-key-{uid}.pem"
    csr_path = DATA_DIR / f".tmp-csr-{uid}.pem"
    cert_path = DATA_DIR / f".tmp-cert-{uid}.pem"
    ext_path = DATA_DIR / f".tmp-ext-{uid}.cnf"

    ext_content = "\n".join([
        "authorityKeyIdentifier=keyid,issuer",
        "basicConstraints=CA:FALSE",
        "keyUsage=digitalSignature,keyEncipherment",
        f"subjectAltName=DNS:{hostname}",
    ])
    ext_path.write_text(ext_content)

    try:
        subprocess.run(
            ["openssl", "genrsa", "-out", str(key_path), "2048"],
            capture_output=True, check=True,
        )
        subprocess.run(
            [
                "openssl", "req", "-new",
                "-key", str(key_path),
                "-out", str(csr_path),
                "-subj", f"/CN={hostname}",
            ],
            capture_output=True, check=True,
        )
        subprocess.run(
            [
                "openssl", "x509", "-req",
                "-in", str(csr_path),
                "-CA", str(CA_CERT_PATH),
                "-CAkey", str(CA_KEY_PATH),
                "-CAcreateserial",
                "-out", str(cert_path),
                "-days", "365",
                "-extfile", str(ext_path),
            ],
            capture_output=True, check=True,
        )

        result = (key_path.read_bytes(), cert_path.read_bytes())
        _cert_cache[hostname] = result
        return result
    finally:
        for f in (key_path, csr_path, cert_path, ext_path):
            Path(f).unlink(missing_ok=True)


def get_ca_cert():
    return _ca_cert
