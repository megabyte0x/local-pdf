"""Generate native analytics configuration. No WebView network access is granted."""
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


def main():
    assets = Path(sys.argv[1])
    endpoint = os.environ.get("LOCALPDF_ANALYTICS_ENDPOINT", "")
    config = assets / ("tools/analytics-endpoint.txt" if len(sys.argv) == 2
                       else "analytics-endpoint.txt")
    if endpoint:
        url = urlsplit(endpoint)
        if (not re.fullmatch(r"https://[a-zA-Z0-9.-]+/[a-zA-Z0-9_./~-]+", endpoint)
                or not url.hostname or "." not in url.hostname
                or not re.search(r"[a-z]$", url.hostname)
                or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", label)
                           for label in url.hostname.split("."))):
            raise SystemExit("LOCALPDF_ANALYTICS_ENDPOINT must be an HTTPS URL with a DNS host "
                             "and path, with no port, credentials, query, or fragment.")
        config.write_text(endpoint, encoding="ascii")
    else:
        config.unlink(missing_ok=True)

    if len(sys.argv) == 4:
        manifest, output = map(Path, sys.argv[2:])
        contents = manifest.read_text(encoding="utf-8")
        if endpoint:
            contents = contents.replace(
                '    <uses-permission android:name="android.permission.CAMERA" />',
                '    <uses-permission android:name="android.permission.CAMERA" />\n'
                '    <uses-permission android:name="android.permission.INTERNET" />',
                1,
            )
        output.write_text(contents, encoding="utf-8")


if __name__ == "__main__":
    main()
