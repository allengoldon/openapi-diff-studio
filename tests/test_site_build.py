"""Automated unit, jsc engine, CSP, subpath, JSON-LD, and static build tests for DevPulse OpenAPI Diff Studio."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = PROJECT_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_site  # noqa: E402

JSC_CANDIDATES = (
    Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"),
    Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"),
)


def _find_jsc() -> Path | None:
    for p in JSC_CANDIDATES:
        if p.is_file():
            return p
    return None


def _run_js(script_files: list[str]) -> subprocess.CompletedProcess[str]:
    jsc_bin = _find_jsc()
    if jsc_bin is not None:
        cmd = [str(jsc_bin), *script_files]
        return subprocess.run(cmd, cwd=str(PROJECT_ROOT), capture_output=True, text=True, timeout=15, check=False)

    node_bin = subprocess.run(["which", "node"], capture_output=True, text=True, check=False).stdout.strip()
    if not node_bin:
        raise RuntimeError("Neither macOS jsc nor node is available to run JS tests")

    loader = "globalThis.print = console.log;\n"
    for sf in script_files:
        loader += f"require({json.dumps(str((PROJECT_ROOT / sf).resolve()))});\n"
    return subprocess.run([node_bin, "-e", loader], cwd=str(PROJECT_ROOT), capture_output=True, text=True, timeout=15, check=False)


class TestOpenApiDiffStudio(unittest.TestCase):
    def test_js_engine_in_jsc(self) -> None:
        proc = _run_js(["src/js/diff-engine.js", "tests/test_diff_engine.js"])
        self.assertEqual(proc.returncode, 0, msg=f"JS tests failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
        self.assertIn("ALL_JS_TESTS_PASSED=6", proc.stdout)

    def test_app_js_zero_network_and_safe_dom(self) -> None:
        app_src = (PROJECT_ROOT / "src" / "js" / "app.js").read_text(encoding="utf-8")
        engine_src = (PROJECT_ROOT / "src" / "js" / "diff-engine.js").read_text(encoding="utf-8")
        for src in (engine_src, app_src):
            self.assertNotIn("fetch(", src)
            self.assertNotIn("XMLHttpRequest", src)
            self.assertNotIn("sendBeacon", src)
            self.assertNotIn("eval(", src)
            self.assertNotIn("innerHTML", src)
            self.assertNotIn("outerHTML", src)

        jsc_bin = _find_jsc()
        if jsc_bin is not None:
            stub = (
                "var document = { readyState: 'complete', documentElement: { setAttribute: function(){}, getAttribute: function(){ return 'light'; } }, addEventListener: function(){}, body: { appendChild: function(){}, removeChild: function(){} }, getElementById: function(){ return null; } };"
                "var localStorage = { getItem: function(){ return null; }, setItem: function(){} };"
            )
            proc = subprocess.run(
                [str(jsc_bin), "-e", stub, "src/js/diff-engine.js", "src/js/app.js"],
                cwd=str(PROJECT_ROOT),
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=f"app.js load error in jsc: {proc.stderr}")

    def test_build_csp_subpath_and_monetization(self) -> None:
        info = build_site.build_site(PROJECT_ROOT)
        synced = build_site.sync_dist_to_root(PROJECT_ROOT)
        self.assertIn(".nojekyll", synced)
        self.assertIn("index.html", synced)
        # home + 3 tools + 3 info + 404 = 8 HTML files
        self.assertEqual(info["page_count"], 8)

        dist = PROJECT_ROOT / "dist"
        required_files = (
            ".nojekyll",
            "index.html",
            "404.html",
            "sitemap.xml",
            "robots.txt",
            "llms.txt",
            "_headers",
            "manifest.webmanifest",
            "build-manifest.json",
            "assets/styles.css",
            "assets/diff-engine.js",
            "assets/app.js",
            "assets/icon.svg",
            "tools/openapi-breaking-diff/index.html",
            "tools/json-schema-webhook-diff/index.html",
            "tools/ci-cd-mcp-automation/index.html",
            "privacy/index.html",
            "about/index.html",
            "contact/index.html",
        )
        for req in required_files:
            self.assertTrue((dist / req).is_file(), msg=f"Missing built file: {req}")
            self.assertTrue((PROJECT_ROOT / req).is_file(), msg=f"Missing root-synced file: {req}")

        headers_txt = (dist / "_headers").read_text(encoding="utf-8")
        self.assertIn("default-src 'none'", headers_txt)
        self.assertIn("connect-src 'none'", headers_txt)

        manifest = json.loads((dist / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertFalse(str(manifest["start_url"]).startswith("/"))
        for icon in manifest["icons"]:
            self.assertFalse(str(icon["src"]).startswith("/"))
            self.assertTrue((dist / str(icon["src"]).lstrip("./")).is_file())

        expected_urls = (
            "https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro",
            "https://apify.com/devpulse_labs/api-changelog-breaking-monitor",
            "https://mcp.apify.com/?actors=devpulse_labs/api-changelog-breaking-monitor",
            "https://github.com/allengoldon/api-changelog-breaking-monitor",
            "https://havsoul.gumroad.com/l/devpulse-all-access-bundle",
            "https://github.com/allengoldon/devpulse-ai-ready-pr-gate",
            "https://allengoldon.github.io/mcp-config-studio/",
            "https://allengoldon.github.io/llms-txt-geo-tools/",
        )
        dist_index = (dist / "index.html").read_text(encoding="utf-8")
        root_index = (PROJECT_ROOT / "index.html").read_text(encoding="utf-8")
        for url in expected_urls:
            self.assertIn(url, dist_index, msg=f"Missing URL {url} in dist/index.html")
            self.assertIn(url, root_index, msg=f"Missing URL {url} in root index.html")
        for dead in ("openapi-payload-diff-inspector-pro", "competitor-changelog-monitor-kit"):
            self.assertNotIn(dead, dist_index)
            self.assertNotIn(dead, root_index)

        html_files = sorted(dist.rglob("*.html"))
        self.assertEqual(len(html_files), 8)
        seen_titles: set[str] = set()
        seen_descs: set[str] = set()

        for html_path in html_files:
            content = html_path.read_text(encoding="utf-8")
            self.assertIn("default-src 'none'", content, msg=f"Missing default-src 'none' in {html_path}")
            self.assertIn("connect-src 'none'", content, msg=f"Missing connect-src 'none' in {html_path}")

            # Zero external CDN scripts/stylesheets and zero inline <style> or inline JS
            self.assertEqual(re.findall(r'<script[^>]+src="https?://[^"]+"', content), [])
            self.assertEqual(re.findall(r'<link[^>]+rel="stylesheet"[^>]+href="https?://[^"]+"', content), [])
            self.assertEqual(re.findall(r"<style\b", content, flags=re.I), [])
            for script_tag in re.findall(r"<script\b([^>]*)>", content, flags=re.I):
                is_ld = 'type="application/ld+json"' in script_tag
                has_src = "src=" in script_tag
                self.assertTrue(is_ld or has_src, msg=f"Disallowed inline <script> under strict CSP in {html_path}")

            title_m = re.search(r"<title>(.*?)</title>", content)
            self.assertIsNotNone(title_m)
            self.assertNotIn(title_m.group(1), seen_titles, msg=f"Duplicate title in {html_path}")
            seen_titles.add(title_m.group(1))

            desc_m = re.search(r'<meta name="description" content="([^"]{25,})">', content)
            self.assertIsNotNone(desc_m, msg=f"Missing/short meta description in {html_path}")
            self.assertNotIn(desc_m.group(1), seen_descs, msg=f"Duplicate meta description in {html_path}")
            seen_descs.add(desc_m.group(1))

            for ld_raw in re.findall(r'<script type="application/ld\+json">(.*?)</script>', content, flags=re.S):
                parsed = json.loads(ld_raw)
                self.assertEqual(parsed.get("@context"), "https://schema.org")

            for ref in re.findall(r'(?:href|src)="([^"#?]+)"', content):
                if ref.startswith("http://") or ref.startswith("https://"):
                    continue
                self.assertFalse(ref.startswith("/"), msg=f"Non-relative subpath-unsafe link {ref} in {html_path}")
                target = (html_path.parent / ref).resolve()
                self.assertTrue(target.exists(), msg=f"Broken relative link {ref} in {html_path}")

        dist_proc = _run_js(["assets/diff-engine.js", "tests/test_diff_engine.js"])
        self.assertEqual(dist_proc.returncode, 0, msg=dist_proc.stderr)
        self.assertIn("ALL_JS_TESTS_PASSED=6", dist_proc.stdout)


if __name__ == "__main__":
    unittest.main()
