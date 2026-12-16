import base64
import binascii
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit


APPLE_PRODUCT_ID = "com.megabyte0x.localpdf.premium"


def main():
    platform, destination = sys.argv[1:]
    config = {
        "premiumTools": json.loads(
            (Path(__file__).resolve().parent.parent / "payments/premium-tools.json").read_text()
        ),
    }
    if platform == "ios":
        origin = os.getenv("LOCALPDF_PAYMENTS_ORIGIN", "")
        key = os.getenv("LOCALPDF_ENTITLEMENT_PUBLIC_KEY", "")
        product_override = os.getenv("LOCALPDF_APPLE_PRODUCT_ID", "")
        product = product_override or APPLE_PRODUCT_ID
        if any((origin, key, product_override)):
            parsed = urlsplit(origin)
            if (parsed.scheme != "https" or not parsed.hostname or parsed.netloc != parsed.hostname
                    or parsed.path or parsed.query or parsed.fragment):
                raise SystemExit("LOCALPDF_PAYMENTS_ORIGIN must be an HTTPS origin.")
            try:
                public_key = base64.b64decode(key, validate=True)
            except binascii.Error:
                public_key = b""
            if len(public_key) != 65 or public_key[0] != 4:
                raise SystemExit("LOCALPDF_ENTITLEMENT_PUBLIC_KEY must be a base64 P-256 X9.63 public key.")
            if not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", product):
                raise SystemExit("Set a valid LOCALPDF_APPLE_PRODUCT_ID.")
            config.update(origin=origin, publicKey=key, appleProductId=product)
    Path(destination, "purchase-config.json").write_text(json.dumps(config), encoding="utf-8")


if __name__ == "__main__":
    main()
