#!/usr/bin/env python3
"""Attach the mobile export adapter and generate the shared tool catalog.

Runs once per build over the staged web tree in `argv[1]`. Every phase checks its inputs
before it writes and its outputs after, so a changed upstream bundle fails the build here
instead of shipping a page without the WebView compatibility or export scripts.
"""
from pathlib import Path
import json
import re
import shutil
import sys

wrapper = Path(__file__).parent

# Generated-tree traversal is bounded. A BentoPDF 2.8.12 build has 153 pages, 3 PDF.js workers
# and 109 catalog tools; an upstream change that multiplies these fails here instead.
html_pages_max = 4096
pdf_workers_max = 16
catalog_tools_max = 1024

compression_size_kb_template = 100
compression_sizes_kb = (50, 300)

head_injection = (
    '<script src="/local-theme.js"></script>'
    '<link rel="stylesheet" href="/local-theme.css">'
    '<script src="/preset-file.js" defer></script>'
    '<script src="/android-webview-compat.js"></script>'
    '<script src="/analytics.js"></script>'
    '<script src="/android-export.js"></script>'
)
bento_injection = '<link rel="stylesheet" href="/android-bento.css">'
# PDF.js refuses to start unless its container is absolutely positioned. WebKit can run the viewer
# before viewer.css has loaded, so the page states that one rule itself.
viewer_container = 'id="viewerContainer"'
viewer_injection = '<style>#viewerContainer { position: absolute; }</style>'
standalone_pages = frozenset({"local-tools.html", "pdf-images.html"})
seo_section = re.compile(
    r'<section\b[^>]*\b(?:id|class)="[^"]*seo[^"]*".*?</section>',
    flags=re.DOTALL | re.IGNORECASE,
)
head_open = re.compile(r'(<head(?:\s[^>]*)?>)', flags=re.IGNORECASE)
catalog_group = re.compile(r'group\("([^"]+)", """\n(.*?)"""\);', flags=re.DOTALL)


def copy_export_adapter(root):
    assert root.is_dir(), root
    for asset in ("analytics.js", "android-export.js", "android-bento.css", "local-theme.js",
                  "local-theme.css", "preset-file.js"):
        source = wrapper / "web" / asset
        assert source.is_file(), source
        shutil.copy(source, root / asset)
        assert (root / asset).stat().st_size == source.stat().st_size, asset


def write_compression_pages(root):
    template_path = root / f"compress-pdf-to-{compression_size_kb_template}kb.html"
    template = template_path.read_text(encoding="utf-8")
    assert f"{compression_size_kb_template} KB" in template, template_path
    for size_kb in compression_sizes_kb:
        assert size_kb != compression_size_kb_template, size_kb
        target = template.replace("100 KB", f"{size_kb} KB").replace("100KB", f"{size_kb}KB")
        target = target.replace("100kb", f"{size_kb}kb")
        target = target.replace('value="100"', f'value="{size_kb}"')
        assert f"{size_kb} KB" in target, size_kb
        (root / f"compress-pdf-to-{size_kb}kb.html").write_text(target, encoding="utf-8")


def prepend_worker_compat(root):
    """PDF.js workers run outside the page, so they need the polyfills prepended directly."""
    compat = (root / "android-webview-compat.js").read_bytes() + b"\n"
    assert len(compat) > 1, "The WebView compatibility bundle is empty"
    pdf_workers = list((root / "assets").glob("pdf.worker-*.js"))
    pdf_workers += list(root.rglob("pdf.worker.mjs"))
    assert len(pdf_workers) <= pdf_workers_max, len(pdf_workers)
    for worker in pdf_workers:
        worker_bytes = worker.read_bytes()
        worker.write_bytes(compat + worker_bytes)
        assert worker.stat().st_size == len(compat) + len(worker_bytes), worker
    return len(pdf_workers)


def inject_page(root, page, content):
    injection = head_injection
    if page.name not in standalone_pages and page.parent == root:
        injection += bento_injection
        # Drop the standalone site's below-the-tool marketing content.
        content = seo_section.sub('', content)
    if viewer_container in content:
        injection += viewer_injection
    return head_open.sub(lambda match: match[0] + injection, content, count=1)


def inject_pages(root):
    pages = list(root.rglob("*.html"))
    assert len(pages) <= html_pages_max, len(pages)
    for page in pages:
        content = page.read_text(encoding="utf-8")
        page.write_text(inject_page(root, page, content), encoding="utf-8")
    return len(pages)


def write_reader(root):
    viewer = root / "pdfjs-viewer"
    viewer_content = (viewer / "viewer.html").read_text(encoding="utf-8")
    assert viewer_injection in viewer_content, "The PDF viewer's container has moved"
    export_script = '<script src="/android-export.js"></script>'
    reader_assets = (
        '<script src="android-reader.js"></script>'
        '<link rel="stylesheet" href="android-reader.css">'
    )
    reader_content = viewer_content.replace(export_script, reader_assets)
    (viewer / "android-reader.html").write_text(reader_content, encoding="utf-8")
    for asset in ("android-reader.js", "android-reader.css"):
        shutil.copy(wrapper / "web" / asset, viewer / asset)
        assert (viewer / asset).is_file(), asset


def read_catalog(catalog_text):
    """Parse Tool.java `group(name, text block)` calls: one `path|title|description` per row.

    An optional fourth field, `hidden`, marks a search-only alias that browsing lists leave out.
    """
    catalog = []
    for group, rows in catalog_group.findall(catalog_text):
        assert group, "A catalog group has no name"
        for row in rows.splitlines():
            if row.strip():
                parts = row.strip().split("|", 3)
                assert len(parts) == 3 or parts[3] == "hidden", row
                tool = dict(group=group, path=parts[0], title=parts[1], description=parts[2])
                if len(parts) == 4:
                    tool["hidden"] = True
                catalog.append(tool)
    if not catalog:
        raise ValueError("The mobile tool catalog is empty")
    assert len(catalog) <= catalog_tools_max, len(catalog)
    return catalog


def write_catalog(root):
    catalog_source = wrapper / "android/src/main/java/app/localpdf/Tool.java"
    catalog = read_catalog(catalog_source.read_text(encoding="utf-8"))
    (root / "tool-catalog.json").write_text(json.dumps(catalog), encoding="utf-8")
    assert json.loads((root / "tool-catalog.json").read_text(encoding="utf-8")) == catalog
    return len(catalog)


def main(argv):
    assert len(argv) >= 2, "Usage: prepare-web.py STAGED_WEB_DIR"
    root = Path(argv[1])
    copy_export_adapter(root)
    write_compression_pages(root)
    prepend_worker_compat(root)
    inject_pages(root)
    write_reader(root)
    write_catalog(root)


if __name__ == "__main__":
    main(sys.argv)
