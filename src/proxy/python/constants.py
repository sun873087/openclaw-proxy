from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent.parent
DATA_DIR = PROJECT_ROOT / "data"
CA_KEY_PATH = DATA_DIR / "ca-key.pem"
CA_CERT_PATH = DATA_DIR / "ca-cert.pem"
DEFAULT_CONFIG_PATH = DATA_DIR / "auth-config.json"

# ANSI colors
R = "\x1b[31m"
G = "\x1b[32m"
Y = "\x1b[33m"
C = "\x1b[36m"
D = "\x1b[2m"
B = "\x1b[1m"
X = "\x1b[0m"
