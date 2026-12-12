#!/usr/bin/env python3
"""Bundle the landing page as one portable, offline HTML file (stdlib only)."""
import base64
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent


def build(output: Path) -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    html = html.replace('<link rel="stylesheet" href="styles.css">',
                        "<style>\n" + (ROOT / "styles.css").read_text(encoding="utf-8") + "\n</style>")
    html = html.replace('<script src="app.js"></script>',
                        "<script>\n" + (ROOT / "app.js").read_text(encoding="utf-8") + "\n</script>")
    def inline_image(match: re.Match) -> str:
        encoded = base64.b64encode((ROOT / match[1]).read_bytes()).decode("ascii")
        return f'src="data:image/png;base64,{encoded}"'
    html = re.sub(r'src="(assets/[^\"]+\.png)"', inline_image, html)
    output.write_text(html, encoding="utf-8")
    print(f"Built {output} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "local-pdf.html")
