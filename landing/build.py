#!/usr/bin/env python3
"""Bundle the landing page as one portable, offline HTML file (stdlib only)."""
import base64
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
# Each media type is checked by its first bytes, so a renamed or truncated file can't slip in.
MEDIA = {
    ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
    ".webp": ("image/webp", b"RIFF"),
    ".woff2": ("font/woff2", b"wOF2"),
}
IMAGE_SOURCE = re.compile(r'(?<=src=")assets/[a-z0-9-]+\.(?:png|jpg|webp)(?=")')
FONT_SOURCE = re.compile(r"(?<=url\(')assets/[a-z0-9-]+\.woff2(?='\))")
FONT_PRELOAD = re.compile(r'\s*<link rel="preload"[^>]*as="font"[^>]*/>')
ICON_LINK = re.compile(r'(?<=href=")assets/app-icon\.png(?=")')


def inline_text(html: str, placeholder: str, filename: str, tag: str) -> str:
    if html.count(placeholder) != 1:
        raise ValueError(f"Expected exactly one bundle placeholder for {filename}")

    content = (ROOT / filename).read_text(encoding="utf-8")
    # A closing tag in the content would end the inline raw-text element early.
    if not content.strip() or f"</{tag}" in content.lower():
        raise ValueError(f"Cannot embed {filename} as inline {tag}")
    return html.replace(placeholder, f"<{tag}>\n{content}\n</{tag}>", 1)


def inline_asset(match: re.Match) -> str:
    path = ROOT / match[0]
    media_type, signature = MEDIA[path.suffix]
    content = path.read_bytes()
    if not content.startswith(signature):
        raise ValueError(f"Expected {media_type}: {path}")
    return f"data:{media_type};base64,{base64.b64encode(content).decode('ascii')}"


def build(output: Path) -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    html = inline_text(html, '<link rel="stylesheet" href="styles.css" />', "styles.css", "style")
    html = inline_text(html, '<script src="app.js"></script>', "app.js", "script")
    html, font_count = FONT_SOURCE.subn(inline_asset, html)
    html = FONT_PRELOAD.sub("", html)
    html = ICON_LINK.sub(inline_asset, html)
    html, image_count = IMAGE_SOURCE.subn(inline_asset, html)
    # Fail instead of silently producing a bundle with missing or external media.
    if font_count != 1 or image_count == 0:
        raise ValueError("Expected the font and every image to be embedded")
    if re.search(r'<img\b[^>]*\bsrc="(?!data:image/)', html):
        raise ValueError("Expected every image to be embedded")

    output.write_text(html, encoding="utf-8")
    print(f"Built {output} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "local-pdf.html")
