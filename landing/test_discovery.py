from html.parser import HTMLParser
import json
from pathlib import Path
import re
import unittest
from urllib.parse import unquote, urljoin, urlsplit
from xml.etree import ElementTree


ROOT = Path(__file__).resolve().parent
SITE = "https://localpdf.megabyte.sh/"
APP_STORE = "https://apps.apple.com/app/local-pdf-offline-toolkit/id6840403845"
SITEMAP_NS = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = set()
        self.links = []
        self.metadata = {}
        self.schemas = []
        self.reading_schema = False
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        if "id" in attrs:
            self.ids.add(attrs["id"])
        self.links.extend(attrs[key] for key in ("href", "src") if key in attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.metadata["canonical"] = attrs["href"]
        if tag == "meta":
            self.metadata[attrs.get("name") or attrs.get("property")] = attrs.get("content")
        if tag == "script":
            self.reading_schema = attrs.get("type") == "application/ld+json"

    def handle_data(self, data):
        if self.reading_schema:
            self.schemas.append(json.loads(data))

    def handle_endtag(self, tag):
        if tag == "script":
            self.reading_schema = False


class DiscoveryTest(unittest.TestCase):
    def local_target(self, url):
        self.assertTrue(url.startswith(SITE), url)
        parts = urlsplit(url.removeprefix(SITE))
        target = ROOT / (unquote(parts.path) or "index.html")
        if not target.suffix:
            # The host serves pages without ".html", so page addresses omit it.
            target = target.with_suffix(".html")
        self.assertTrue(target.is_file(), url)
        if parts.fragment and target.suffix == ".html":
            self.assertIn(unquote(parts.fragment), Page(target).ids, url)
        return target

    def test_pages_and_sitemap(self):
        sitemap = ElementTree.parse(ROOT / "sitemap.xml")
        self.assertEqual(sitemap.getroot().tag, f"{{{SITEMAP_NS['s']}}}urlset")
        urls = [loc.text for loc in sitemap.findall("s:url/s:loc", SITEMAP_NS)]
        self.assertEqual(len(urls), len(set(urls)), "Duplicate sitemap entry")
        self.assertIn(SITE, urls)

        home = Page(ROOT / "index.html")
        home_links = {urljoin(SITE, href) for href in home.links}
        self.assertEqual({f"{url}.html" for url in set(urls) - {SITE}}, {
            url for url in home_links if url.startswith(SITE) and url.endswith(".html")
        } - {urljoin(SITE, "privacy.html")})
        for url in urls:
            with self.subTest(url=url):
                page = Page(self.local_target(url))
                self.assertEqual(page.metadata.get("canonical"), url)
                self.assertEqual(page.metadata.get("og:url"), url)
                for key in ("description", "og:description", "og:title", "twitter:card"):
                    self.assertTrue(page.metadata.get(key), key)
                self.assertTrue(page.schemas)
                for schema in page.schemas:
                    self.assertEqual(schema["@context"], "https://schema.org")
                    if schema.get("@type") == "HowTo":
                        self.assertEqual(schema["url"], url)
                        self.assertGreater(len(schema["step"]), 1)
                        for step in schema["step"]:
                            self.assertEqual(step["@type"], "HowToStep")
                            self.assertEqual(self.local_target(step["url"]), self.local_target(url))
                for key in ("og:image", "twitter:image"):
                    if key in page.metadata:
                        self.local_target(page.metadata[key])
                for link in page.links:
                    resolved = urljoin(url, link)
                    if urlsplit(resolved).netloc == urlsplit(SITE).netloc:
                        self.local_target(resolved)

    def test_privacy_policy_links(self):
        url = urljoin(SITE, "privacy.html")
        home = Page(ROOT / "index.html")
        self.assertIn(url, {urljoin(SITE, link) for link in home.links})
        policy = Page(self.local_target(url))
        self.assertIn("https://github.com/megabyte0x/local-pdf/issues", policy.links)
        local_links = {urljoin(url, link) for link in policy.links if not urlsplit(link).netloc}
        self.assertTrue({f"{SITE}index.html", f"{SITE}styles.css", f"{url}#main"} <= local_links)
        for link in local_links:
            self.local_target(link)

    def test_discovery_files_list_the_site(self):
        robots = (ROOT / "robots.txt").read_text(encoding="utf-8")
        self.assertIn(f"Sitemap: {SITE}sitemap.xml", robots.splitlines())
        llms = (ROOT / "llms.txt").read_text(encoding="utf-8")
        llms_links = set(re.findall(r"\]\((https?://[^)]+)\)", llms))
        sitemap = ElementTree.parse(ROOT / "sitemap.xml")
        urls = {loc.text for loc in sitemap.findall("s:url/s:loc", SITEMAP_NS)}
        self.assertEqual({link for link in llms_links if link.startswith(SITE)}, urls)
        self.assertIn("https://github.com/megabyte0x/local-pdf", llms_links)

    def test_app_store_link_is_the_same_everywhere(self):
        home = Page(ROOT / "index.html")
        self.assertEqual(home.links.count(APP_STORE), 3, "Expected both buttons and the FAQ to link it")
        app = home.schemas[0]["@graph"][0]
        self.assertIn(APP_STORE, [offer["url"] for offer in app["offers"]])
        for name in ("app.js", "llms.txt", *sorted(path.name for path in ROOT.glob("*.html") if path.name != "local-pdf.html")):
            with self.subTest(file=name):
                text = (ROOT / name).read_text(encoding="utf-8")
                urls = re.findall(r"https://apps\.apple\.com/[^\s\"')<]+", text)
                self.assertEqual(set(urls), {APP_STORE})

    def test_faq_matches_its_search_data(self):
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        visible = re.sub(r"<[^>]+>", "", html[html.index('<div class="faq-list">'):])
        faq = Page(ROOT / "index.html").schemas[0]["@graph"][1]["mainEntity"]
        self.assertGreater(len(faq), 1)
        for question in faq:
            with self.subTest(question=question["name"]):
                self.assertIn(question["name"], visible)
                self.assertIn(question["acceptedAnswer"]["text"], visible)

    def test_no_third_party_requests(self):
        for path in ROOT.glob("*.html"):
            html = path.read_text(encoding="utf-8")
            loaded = re.findall(r'<(?:script|img|iframe|source|video)\b[^>]*\bsrc="([^"]+)"', html)
            loaded += re.findall(r'<link\b[^>]*rel="(?:stylesheet|preload|icon)"[^>]*href="([^"]+)"', html)
            for url in loaded:
                with self.subTest(page=path.name, url=url[:60]):
                    self.assertFalse(urlsplit(url).netloc)
        self.assertNotIn("http", (ROOT / "styles.css").read_text(encoding="utf-8"))

    def test_app_store_text_limits(self):
        config = json.loads((ROOT.parent / "store.config.json").read_text(encoding="utf-8"))
        listing = config["apple"]["info"]["en-US"]
        limits = {"title": 30, "subtitle": 30, "promoText": 170, "description": 4000, "releaseNotes": 4000}
        for name, limit in limits.items():
            with self.subTest(field=name):
                self.assertTrue(listing[name])
                self.assertLessEqual(len(listing[name]), limit)
        keywords = listing["keywords"]
        self.assertLessEqual(len(",".join(keywords).encode()), 100)
        self.assertEqual(len(keywords), len(set(keywords)))
        for word in keywords:
            self.assertRegex(word, r"^[a-z0-9]+$")

    def test_google_play_text_limits(self):
        copy = (ROOT.parent / "docs" / "store-listing.md").read_text(encoding="utf-8")
        platforms = dict(re.findall(r"^## ([^\n]+)\n(.*?)(?=^## |\Z)", copy, re.M | re.S))
        limits = {"App name": 30, "Short description": 80, "Full description": 4000}
        fields = dict(re.findall(r"^### ([^\n]+)\n(.*?)(?=^### |\Z)", platforms["Google Play"], re.M | re.S))
        for name, limit in limits.items():
            with self.subTest(field=name):
                value = fields[name].strip()
                self.assertTrue(value)
                self.assertLessEqual(len(value), limit)
