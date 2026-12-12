#!/usr/bin/env python3
"""Bundle the landing page as one portable, offline HTML file (stdlib only)."""
import base64
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
IMAGE_SOURCE = re.compile(r'src="(assets/[a-z0-9-]+\.png)"')


def inline_text(html: str, placeholder: str, filename: str, tag: str) -> str:
    if html.count(placeholder) != 1:
        raise ValueError(f"Expected exactly one bundle placeholder for {filename}")

    content = (ROOT / filename).read_text(encoding="utf-8")
    # A closing tag in the content would end the inline raw-text element early.
    if not content.strip() or f"</{tag}" in content.lower():
        raise ValueError(f"Cannot embed {filename} as inline {tag}")
    return html.replace(placeholder, f"<{tag}>\n{content}\n</{tag}>", 1)


def inline_image(match: re.Match[str]) -> str:
    path = ROOT / match[1]
    image = path.read_bytes()
    if not image.startswith(PNG_SIGNATURE):
        raise ValueError(f"Expected a PNG screenshot: {path}")
    encoded = base64.b64encode(image).decode("ascii")
    return f'src="data:image/png;base64,{encoded}"'


def build(output: Path) -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    html = inline_text(html, '<link rel="stylesheet" href="styles.css" />', "styles.css", "style")
    html = inline_text(html, '<script src="app.js"></script>', "app.js", "script")
    html, screenshot_count = IMAGE_SOURCE.subn(inline_image, html)
    # Fail instead of silently producing a bundle with missing or external screenshots.
    if screenshot_count == 0 or re.search(r'<img\b[^>]*\bsrc="(?!data:image/png;base64,)', html):
        raise ValueError("Expected every screenshot to be embedded as a PNG")

    output.write_text(html, encoding="utf-8")
    print(f"Built {output} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "local-pdf.html")
