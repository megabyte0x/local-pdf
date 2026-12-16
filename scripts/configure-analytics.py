"""Generate native analytics configuration. No WebView network access is granted."""
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


def main():
    assets = Path(sys.argv[1])
    host = os.environ.get("LOCALPDF_POSTHOG_HOST", "")
    key = os.environ.get("LOCALPDF_POSTHOG_KEY", "")
    enabled = bool(host and key)
    config_dir = assets / "tools" if len(sys.argv) == 2 else assets
    config = config_dir / "posthog-config.json"
    (config_dir / "analytics-endpoint.txt").unlink(missing_ok=True)
    if enabled:
        if not re.fullmatch(r"https://[a-zA-Z0-9.-]+/?", host):
            raise SystemExit("LOCALPDF_POSTHOG_HOST must be an HTTPS origin without a port or path.")
        url = urlsplit(host)
        if (not url.hostname or "." not in url.hostname
                or not re.search(r"[a-z]$", url.hostname)
                or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", label)
                           for label in url.hostname.split("."))):
            raise SystemExit("LOCALPDF_POSTHOG_HOST must use a DNS hostname.")
        if not re.fullmatch(r"phc_[a-zA-Z0-9_-]+", key):
            raise SystemExit("LOCALPDF_POSTHOG_KEY must be a PostHog project token (phc_…).")
        config.write_text(json.dumps({"endpoint": f"https://{url.hostname}/batch/", "key": key}),
                          encoding="ascii")
    else:
        config.unlink(missing_ok=True)

    if len(sys.argv) == 4:
        manifest, output = map(Path, sys.argv[2:])
        contents = manifest.read_text(encoding="utf-8")
        if enabled:
            contents = contents.replace(
                '    <uses-permission android:name="android.permission.CAMERA" />',
                '    <uses-permission android:name="android.permission.CAMERA" />\n'
                '    <uses-permission android:name="android.permission.INTERNET" />',
                1,
            )
        output.write_text(contents, encoding="utf-8")


if __name__ == "__main__":
    main()
