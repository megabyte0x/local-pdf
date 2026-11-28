#!/usr/bin/env python3
"""Attach the mobile export adapter and generate the shared tool catalog."""
from pathlib import Path
import json
import re
import shutil
import sys


root = Path(sys.argv[1])
wrapper = Path(__file__).parent
shutil.copy(wrapper / "web/android-export.js", root / "android-export.js")
shutil.copy(wrapper / "web/android-bento.css", root / "android-bento.css")

compression_template = (root / "compress-pdf-to-100kb.html").read_text(encoding="utf-8")
for size in (50, 300):
    target = compression_template.replace("100 KB", f"{size} KB").replace("100KB", f"{size}KB")
    target = target.replace("100kb", f"{size}kb").replace('value="100"', f'value="{size}"')
    (root / f"compress-pdf-to-{size}kb.html").write_text(target, encoding="utf-8")

compat = (root / "android-webview-compat.js").read_bytes() + b"\n"
pdf_workers = list((root / "assets").glob("pdf.worker-*.js")) + list(root.rglob("pdf.worker.mjs"))
for worker in pdf_workers:
    worker.write_bytes(compat + worker.read_bytes())

for page in root.rglob("*.html"):
    content = page.read_text(encoding="utf-8")
    injection = '<script src="/android-webview-compat.js"></script><script src="/android-export.js"></script>'
    if page.name not in {"local-tools.html", "pdf-images.html"} and page.parent == root:
        injection += '<link rel="stylesheet" href="/android-bento.css">'
        # Drop the standalone site's below-the-tool marketing content.
        content = re.sub(r'<section\b[^>]*\b(?:id|class)="[^"]*seo[^"]*".*?</section>', '',
                         content, flags=re.DOTALL | re.IGNORECASE)
    content = re.sub(r'(<head(?:\s[^>]*)?>)', lambda match: match[0] + injection,
                     content, flags=re.IGNORECASE, count=1)
    page.write_text(content, encoding="utf-8")

viewer = root / "pdfjs-viewer"
viewer_content = (viewer / "viewer.html").read_text(encoding="utf-8")
viewer_content = viewer_content.replace('<script src="/android-export.js"></script>',
                                        '<script src="android-reader.js"></script>'
                                        '<link rel="stylesheet" href="android-reader.css">')
(viewer / "android-reader.html").write_text(viewer_content, encoding="utf-8")
for asset in ("android-reader.js", "android-reader.css"):
    shutil.copy(wrapper / "web" / asset, viewer / asset)

catalog_source = wrapper / "android/src/main/java/app/localpdf/Tool.java"
catalog = []
for group, rows in re.findall(r'group\("([^"]+)", """\n(.*?)"""\);',
                              catalog_source.read_text(encoding="utf-8"), re.DOTALL):
    for row in rows.splitlines():
        if row.strip():
            path, title, description = row.strip().split("|", 2)
            catalog.append(dict(group=group, path=path, title=title, description=description))
if not catalog:
    raise ValueError("The mobile tool catalog is empty")
(root / "tool-catalog.json").write_text(json.dumps(catalog), encoding="utf-8")
