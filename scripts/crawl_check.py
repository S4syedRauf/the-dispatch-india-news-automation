"""Usage: python crawl_check.py https://yourdomain.in/news/some-article"""
import json, re, sys, urllib.request, urllib.robotparser
from urllib.parse import urljoin

BOTS = ["Googlebot", "Bingbot", "OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"]

def inspect_html(html: str) -> list[str]:
    problems = []
    blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
    types = []
    for b in blocks:
        try:
            types.append(json.loads(b).get("@type"))
        except (ValueError, AttributeError):
            problems.append("invalid JSON-LD")
    if "NewsArticle" not in types:
        problems.append("no NewsArticle JSON-LD")
    if 'rel="canonical"' not in html:
        problems.append("no canonical link")
    if re.search(r'<meta[^>]+content="[^"]*(noindex|nosnippet)', html):
        problems.append("noindex or nosnippet set")
    if "<h1" not in html:
        problems.append("no h1 in server HTML")
    return problems

def main(url: str) -> int:
    rp = urllib.robotparser.RobotFileParser(urljoin(url, "/robots.txt"))
    rp.read()
    problems = [f"robots.txt blocks {b}" for b in BOTS if not rp.can_fetch(b, url)]
    pages = []
    for bot in BOTS:
        req = urllib.request.Request(url, headers={"User-Agent": f"Mozilla/5.0 (compatible; {bot})"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                pages.append(r.read().decode("utf-8", "replace"))
        except Exception as e:
            problems.append(f"{bot} fetch failed: {e}")
    if pages:
        problems += inspect_html(pages[0])
    print("\n".join(problems) or "PASS")
    return 1 if problems else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
