"""Usage: python epaper.py https://yourdomain.in/epaper/2026-12-29 edition.pdf"""
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.goto(sys.argv[1], wait_until="networkidle")
    page.pdf(path=sys.argv[2], format="A4", print_background=True,
             margin={"top": "12mm", "bottom": "12mm", "left": "10mm", "right": "10mm"})
    browser.close()
