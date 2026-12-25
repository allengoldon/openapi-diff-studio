#!/usr/bin/env python3
"""Zero-dependency static site generator for DevPulse OpenAPI Diff Studio."""

from __future__ import annotations

import hashlib
import html
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]

SYNC_ROOT_FILES = (
    ".nojekyll",
    "index.html",
    "404.html",
    "sitemap.xml",
    "robots.txt",
    "llms.txt",
    "_headers",
    "manifest.webmanifest",
    "build-manifest.json",
)
SYNC_ROOT_DIRS = (
    "assets",
    "tools",
    "privacy",
    "about",
    "contact",
)


def rel_prefix(depth: int) -> str:
    return "./" if depth == 0 else "../" * depth


def rel_target(from_parts: list[str], to_parts: list[str]) -> str:
    from_dir = "/".join(from_parts) if from_parts else "."
    to_dir = "/".join(to_parts) if to_parts else "."
    rel = os.path.relpath(to_dir, from_dir)
    if rel == ".":
        return "./"
    return rel.rstrip("/") + "/"


def canonical_for(base_url: str, parts: list[str]) -> str:
    clean = base_url.rstrip("/")
    if not parts:
        return f"{clean}/"
    return f"{clean}/{'/'.join(parts)}/"


def write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def render_workbench_html(default_mode: str = "auto") -> str:
    return f"""  <section id="diffWorkbench" class="card" data-default-mode="{html.escape(default_mode)}" aria-label="Interactive OpenAPI, JSON Schema and Webhook Diff Workbench">
    <div class="toolbar-row">
      <div class="btn-group" role="group" aria-label="Comparison Mode">
        <button id="modeAutoBtn" class="btn btn-sm active" type="button">Auto-Detect</button>
        <button id="modeOpenApiBtn" class="btn btn-sm" type="button">OpenAPI 3.x / Swagger 2.0</button>
        <button id="modeJsonSchemaBtn" class="btn btn-sm" type="button">JSON Schema</button>
        <button id="modeWebhookBtn" class="btn btn-sm" type="button">Webhook / JSON Payload</button>
      </div>
      <div class="btn-group" role="group" aria-label="Sample Presets">
        <span class="muted-small">Presets:</span>
        <button id="sampleOpenApiBtn" class="btn btn-sm" type="button">Billing OpenAPI 3.0</button>
        <button id="sampleSwagger2Btn" class="btn btn-sm" type="button">Orders Swagger 2.0</button>
        <button id="sampleJsonSchemaBtn" class="btn btn-sm" type="button">Checkout JSON Schema</button>
        <button id="sampleWebhookBtn" class="btn btn-sm" type="button">Invoice Webhook</button>
      </div>
    </div>

    <div class="editor-grid">
      <div class="editor-pane">
        <div class="editor-header">
          <label class="editor-label" for="leftSpecInput">Baseline (Old v1 Spec / Schema / Payload)</label>
          <label class="file-label">Load Local File <input id="leftFileInput" type="file" accept=".json,.yaml,.yml,.txt"></label>
        </div>
        <textarea id="leftSpecInput" class="code-textarea" spellcheck="false" placeholder="Paste baseline OpenAPI 3.x / Swagger 2.0 (JSON or YAML), JSON Schema, or Webhook Payload..."></textarea>
      </div>
      <div class="editor-pane">
        <div class="editor-header">
          <label class="editor-label" for="rightSpecInput">Candidate (New v2 Spec / Schema / Payload)</label>
          <label class="file-label">Load Local File <input id="rightFileInput" type="file" accept=".json,.yaml,.yml,.txt"></label>
        </div>
        <textarea id="rightSpecInput" class="code-textarea" spellcheck="false" placeholder="Paste candidate OpenAPI 3.x / Swagger 2.0 (JSON or YAML), JSON Schema, or Webhook Payload..."></textarea>
      </div>
    </div>

    <div id="volatileKeysRow" class="volatile-row">
      <label><input id="ignoreVolatileCheckbox" type="checkbox" checked> Ignore volatile payload keys:</label>
      <input id="volatileKeysInput" class="text-input" type="text" value="timestamp, created_at, updated_at, request_id, trace_id, event_id, idempotency_key" aria-label="Comma-separated volatile payload keys">
    </div>

    <div class="toolbar-row mt-sm">
      <div class="btn-group">
        <button id="runDiffBtn" class="btn btn-primary" type="button">Run Breaking-Change Diff</button>
        <button id="swapSpecsBtn" class="btn" type="button">Swap Old / New</button>
        <button id="formatSpecsBtn" class="btn" type="button">Pretty-Print JSON</button>
        <button id="clearSpecsBtn" class="btn" type="button">Clear</button>
      </div>
      <span class="muted-small">100% browser-local execution · <code>$ref</code> &amp; <code>allOf</code> resolved on-device</span>
    </div>

    <div id="diffErrorAlert" class="error-alert hidden" role="alert"></div>
  </section>

  <section class="card" aria-label="Breaking-Change Audit Scorecard and Findings">
    <div class="scorecard-bar">
      <div class="verdict-group">
        <span id="verdictBadge" class="verdict-pill verdict-breaking">BREAKING CHANGES DETECTED</span>
        <span id="semverBadge" class="pill">SemVer Bump: MAJOR</span>
      </div>
      <div class="btn-group">
        <button id="copyMarkdownBtn" class="btn btn-sm" type="button">Copy Markdown</button>
        <button id="downloadMarkdownBtn" class="btn btn-primary btn-sm" type="button">Download BREAKING-CHANGES.md</button>
        <button id="downloadJsonBtn" class="btn btn-sm" type="button">Download JSON Report</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-box">
        <div class="kpi-label">Breaking Changes</div>
        <div id="kpiBreaking" class="kpi-value kpi-danger">0</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Warnings &amp; Deprecations</div>
        <div id="kpiWarning" class="kpi-value kpi-warn">0</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Non-Breaking Additions</div>
        <div id="kpiNonBreaking" class="kpi-value kpi-success">0</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Total Findings</div>
        <div id="kpiTotal" class="kpi-value">0</div>
      </div>
    </div>

    <div class="toolbar-row">
      <div class="btn-group" role="group" aria-label="Filter findings by severity">
        <button id="filterAllBtn" class="btn btn-sm active" type="button">All</button>
        <button id="filterBreakingBtn" class="btn btn-sm" type="button">Breaking</button>
        <button id="filterWarningBtn" class="btn btn-sm" type="button">Warning</button>
        <button id="filterNonBreakingBtn" class="btn btn-sm" type="button">Non-Breaking</button>
      </div>
      <input id="diffSearchInput" class="text-input" type="search" placeholder="Filter by endpoint, rule, field, or JSONPath..." aria-label="Filter diff findings">
    </div>

    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Severity</th>
            <th>Rule &amp; Category</th>
            <th>Target &amp; Location</th>
            <th>Impact &amp; Remediation</th>
          </tr>
        </thead>
        <tbody id="diffTableBody"></tbody>
      </table>
      <div id="diffEmptyState" class="empty-state hidden">No findings to display.</div>
    </div>

    <div class="mt-md">
      <label class="editor-label" for="markdownPreview">Generated Breaking-Change Markdown Changelog (<code>BREAKING-CHANGES.md</code>)</label>
      <textarea id="markdownPreview" class="markdown-preview mt-xs" readonly aria-label="Generated Breaking-Change Markdown Changelog"></textarea>
    </div>
  </section>"""


def render_ctas_section(products: list[dict[str, Any]]) -> str:
    cards: list[str] = []
    for item in products:
        extra = ""
        if item.get("secondary_url"):
            extra += f'<a class="btn btn-sm" href="{html.escape(item["secondary_url"])}" target="_blank" rel="sponsored noopener noreferrer">Hosted MCP URL →</a>'
        if item.get("github_url"):
            extra += f'<a class="btn btn-sm" href="{html.escape(item["github_url"])}" target="_blank" rel="noopener noreferrer">GitHub Source →</a>'
        cards.append(
            f"""      <article class="cta-card">
        <div>
          <span class="pill">{html.escape(item["badge"])}</span>
          <h3>{html.escape(item["title"])}</h3>
          <p>{html.escape(item["description"])}</p>
        </div>
        <div class="btn-group">
          <a class="btn btn-primary btn-sm" href="{html.escape(item["url"])}" target="_blank" rel="{html.escape(item["rel"])}">{html.escape(item["cta_label"])}</a>
          {extra}
        </div>
      </article>"""
        )
    return (
        '  <section aria-label="Upgrade to Chrome Extension, Apify MCP and All-Access Bundle">\n'
        '    <h2 class="section-heading">Automate API Breaking-Change Detection Across Browser, CI/CD &amp; MCP</h2>\n'
        '    <div class="grid-4">\n'
        + "\n".join(cards)
        + "\n    </div>\n  </section>"
    )


def render_rules_matrix() -> str:
    return """  <section class="card" aria-label="Supported Breaking-Change Rules Matrix">
    <h2 class="pane-title">Semantic Breaking-Change Detection Matrix (OpenAPI 3.x, Swagger 2.0 &amp; JSON Schema)</h2>
    <p class="muted-small">Evaluated locally with JSON Pointer <code>$ref</code> resolution and <code>allOf</code> schema merging.</p>
    <div class="table-wrap mt-sm">
      <table class="data-table">
        <thead>
          <tr>
            <th>Rule Code</th>
            <th>Default Severity</th>
            <th>Trigger Condition</th>
            <th>Why It Breaks Consumers</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><code>ENDPOINT_REMOVED</code></td>
            <td><span class="sev-badge sev-breaking">BREAKING</span></td>
            <td>Path or HTTP method deleted from <code>paths</code></td>
            <td>Existing SDKs and integrations immediately receive HTTP 404/405.</td>
          </tr>
          <tr>
            <td><code>PARAM_REQUIRED_ADDED</code> / <code>PARAM_BECAME_REQUIRED</code></td>
            <td><span class="sev-badge sev-breaking">BREAKING</span></td>
            <td>New required query/header/path parameter or optional→required flip</td>
            <td>Unmodified client requests fail request validation with 400/422.</td>
          </tr>
          <tr>
            <td><code>REQ_REQUIRED_PROP_ADDED</code> / <code>SCHEMA_REQUIRED_PROP_ADDED</code></td>
            <td><span class="sev-badge sev-breaking">BREAKING</span></td>
            <td>New field added to <code>required[]</code> in request body or JSON Schema</td>
            <td>Existing payloads omitting the new key are rejected.</td>
          </tr>
          <tr>
            <td><code>REQ_ENUM_NARROWED</code> / <code>SCHEMA_ENUM_NARROWED</code></td>
            <td><span class="sev-badge sev-breaking">BREAKING</span></td>
            <td>Previously valid <code>enum</code> option removed from input schema</td>
            <td>Clients sending legacy enum constants fail validation.</td>
          </tr>
          <tr>
            <td><code>RES_PROP_REMOVED</code> / <code>RESPONSE_STATUS_REMOVED</code></td>
            <td><span class="sev-badge sev-breaking">BREAKING</span></td>
            <td>Response property or 2xx status code deleted</td>
            <td>Typed clients deserializing removed keys throw null/key errors.</td>
          </tr>
          <tr>
            <td><code>RES_ENUM_WIDENED</code></td>
            <td><span class="sev-badge sev-breaking">BREAKING</span></td>
            <td>Server response introduces undocumented <code>enum</code> value</td>
            <td>Strict generated SDK switches/enums fail on unknown variants.</td>
          </tr>
          <tr>
            <td><code>OPERATION_DEPRECATED</code> / <code>RES_PROP_BECAME_OPTIONAL</code></td>
            <td><span class="sev-badge sev-warning">WARNING</span></td>
            <td>Operation marked <code>deprecated: true</code> or response key made optional</td>
            <td>Requires migration planning and null-safety checks without immediate breakage.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>"""


def render_sister_sites_section(sisters: list[dict[str, Any]]) -> str:
    cards: list[str] = []
    for site in sisters:
        cards.append(
            f"""      <article class="card">
        <span class="pill">Zero-Upload Suite</span>
        <h3>{html.escape(site["name"])}</h3>
        <p>{html.escape(site["summary"])}</p>
        <a class="btn btn-sm" href="{html.escape(site["url"])}" target="_blank" rel="noopener noreferrer">Open Suite →</a>
      </article>"""
        )
    return (
        '  <section aria-label="DevPulse Zero-Upload Web Suites">\n'
        '    <h2 class="section-heading">Sister Free Zero-Upload Browser Suites by DevPulse Labs</h2>\n'
        '    <div class="grid-3">\n'
        + "\n".join(cards)
        + "\n    </div>\n  </section>"
    )


def render_shell(
    *,
    cfg: dict[str, Any],
    current_parts: list[str],
    body_attr: str,
    title: str,
    description: str,
    canonical_url: str,
    json_ld_blocks: list[dict[str, Any]],
    body_html: str,
) -> str:
    site = cfg["site"]
    depth = len(current_parts)
    root_rel = rel_prefix(depth)

    home_href = rel_target(current_parts, [])
    oa_href = rel_target(current_parts, ["tools", "openapi-breaking-diff"])
    js_href = rel_target(current_parts, ["tools", "json-schema-webhook-diff"])
    auto_href = rel_target(current_parts, ["tools", "ci-cd-mcp-automation"])
    about_href = rel_target(current_parts, ["about"])
    privacy_href = rel_target(current_parts, ["privacy"])
    contact_href = rel_target(current_parts, ["contact"])

    def active_cls(target: list[str]) -> str:
        return ' class="active"' if current_parts == target else ""

    ld_tags = "\n".join(
        f'  <script type="application/ld+json">{json.dumps(block, ensure_ascii=False)}</script>'
        for block in json_ld_blocks
    )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="{html.escape(site['csp'])}">
  <title>{html.escape(title)}</title>
  <meta name="description" content="{html.escape(description)}">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="{html.escape(canonical_url)}">
  <link rel="icon" type="image/svg+xml" href="{root_rel}assets/icon.svg">
  <link rel="manifest" href="{root_rel}manifest.webmanifest">
  <link rel="stylesheet" href="{root_rel}assets/styles.css">
{ld_tags}
</head>
<body data-tool-page="{html.escape(body_attr)}">
  <header class="topbar">
    <div class="container topbar-inner">
      <a href="{html.escape(home_href)}" class="brand">
        <img src="{root_rel}assets/icon.svg" alt="DevPulse OpenAPI Diff Studio icon">
        <span>{html.escape(site['name'])}</span>
        <span class="brand-badge">connect-src 'none'</span>
      </a>
      <nav class="nav-links" aria-label="Primary Navigation">
        <a href="{html.escape(home_href)}"{active_cls([])}>Diff Studio</a>
        <a href="{html.escape(oa_href)}"{active_cls(["tools", "openapi-breaking-diff"])}>OpenAPI Diff</a>
        <a href="{html.escape(js_href)}"{active_cls(["tools", "json-schema-webhook-diff"])}>JSON Schema &amp; Webhook</a>
        <a href="{html.escape(auto_href)}"{active_cls(["tools", "ci-cd-mcp-automation"])}>24/7 CI/CD &amp; MCP</a>
        <a href="{html.escape(about_href)}"{active_cls(["about"])}>About</a>
        <a href="{html.escape(privacy_href)}"{active_cls(["privacy"])}>Privacy</a>
        <a href="{html.escape(contact_href)}"{active_cls(["contact"])}>Contact</a>
        <button id="themeToggleBtn" class="btn btn-sm" type="button">Dark Theme</button>
      </nav>
    </div>
  </header>

  <main class="container">
{body_html}
    <section class="dp-wl-banner" aria-label="White-Label Deliverable Preview and Upgrade">
      <span class="dp-wl-kicker">CI/CD Gate &amp; White-Label Dossier Preview</span>
      <h2 class="dp-wl-title">Block Breaking OpenAPI Changes in GitHub PRs &amp; Inside VS Code / Cursor</h2>
      <p class="dp-wl-desc">Automate OpenAPI 3.x breaking-change gating with our free GitHub Marketplace Action, or upgrade to IDE diagnostics, SARIF export, and white-label compliance deliverables.</p>
      <div class="dp-wl-actions">
        <a class="dp-wl-btn dp-wl-btn-primary" href="https://github.com/marketplace/actions/devpulse-ai-ready-pr-gate" target="_blank" rel="noopener noreferrer">Install GitHub Marketplace PR Gate</a>
        <a class="dp-wl-btn" href="https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro" target="_blank" rel="noopener noreferrer">Workspace Guardian Pro ($29 / $59)</a>
        <a class="dp-wl-btn" href="https://allengoldon.github.io/guides/openapi-breaking-change-ci-pr-gate-guide.html" target="_blank" rel="noopener noreferrer">OpenAPI CI PR Gate Playbook</a>
        <a class="dp-wl-btn" href="https://allengoldon.github.io/demos/devsecops-dockerfile-kev-sandbox.html" target="_blank" rel="noopener noreferrer">Dockerfile &amp; KEV Sandbox</a>
        <a class="dp-wl-btn" href="https://allengoldon.github.io/previews/devsecops-compliance-dossier.html" target="_blank" rel="noopener noreferrer">Preview Live DevSecOps Dossier</a>
        <a class="dp-wl-btn" href="https://havsoul.gumroad.com/l/devpulse-all-access-bundle" target="_blank" rel="noopener noreferrer">All-Access Bundle ($99 / $149)</a>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <span>Built by <strong>{html.escape(site['author'])}</strong> · Strict CSP <code>default-src 'none'; connect-src 'none'</code> · Zero uploads, zero tracking.</span>
      <div class="btn-group">
        <a href="{html.escape(privacy_href)}">Zero-Upload Privacy</a>
        <a href="https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro" target="_blank" rel="sponsored noopener noreferrer">Guardian Pro ($29/$59)</a>
        <a href="https://apify.com/devpulse_labs/api-changelog-breaking-monitor" target="_blank" rel="sponsored noopener noreferrer">Apify Flagship #1</a>
        <a href="https://havsoul.gumroad.com/l/devpulse-all-access-bundle" target="_blank" rel="sponsored noopener noreferrer">All-Access Bundle ($99/$149)</a>
      </div>
    </div>
  </footer>

  <div id="toastMsg" class="toast hidden" role="status" aria-live="polite"></div>
  <script src="{root_rel}assets/diff-engine.js" defer></script>
  <script src="{root_rel}assets/app.js" defer></script>
</body>
</html>
"""


def build_home_body(cfg: dict[str, Any]) -> str:
    return "\n".join(
        [
            """  <section class="hero">
    <h1>OpenAPI 3.x, Swagger 2.0 &amp; JSON Schema Breaking-Change Diff Studio</h1>
    <p>Paste two OpenAPI 3.x / Swagger 2.0 specs (JSON or YAML), standalone JSON Schemas, or Webhook JSON payloads to detect deleted endpoints, new required fields, enum narrowing, and removed response properties — 100% locally in your browser with downloadable <code>BREAKING-CHANGES.md</code> release notes.</p>
    <div class="privacy-banner">
      <span><strong>Zero-Upload Guarantee:</strong> Enforced by <code>default-src 'none'; connect-src 'none'</code>. Proprietary schemas and production payloads never leave your machine.</span>
      <a class="btn btn-primary btn-sm" href="https://apify.com/devpulse_labs/api-changelog-breaking-monitor" target="_blank" rel="sponsored noopener noreferrer">Need 24/7 Cloud &amp; MCP Diffing? →</a>
    </div>
  </section>""",
            render_workbench_html("auto"),
            render_ctas_section(cfg["featured_products"]),
            render_rules_matrix(),
            render_sister_sites_section(cfg["sister_sites"]),
        ]
    )


def build_tool_page_body(cfg: dict[str, Any], tool: dict[str, Any]) -> str:
    if tool["slug"] == "ci-cd-mcp-automation":
        mcp_snippet = json.dumps(
            {
                "mcpServers": {
                    "api-changelog-breaking-monitor": {
                        "url": "https://mcp.apify.com/?actors=devpulse_labs/api-changelog-breaking-monitor",
                        "headers": {"Authorization": "Bearer YOUR_APIFY_TOKEN"},
                    }
                }
            },
            indent=2,
        )
        gha_snippet = """name: OpenAPI Breaking-Change Gate
on:
  pull_request:
    paths: ["openapi/**/*.json", "openapi/**/*.yaml"]
jobs:
  api-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run DevPulse API Changelog & Breaking Monitor
        run: python3 -m src.cli diff --old origin/main:openapi.json --new openapi.json --fail-on-breaking"""
        return "\n".join(
            [
                f"""  <section class="hero">
    <h1>{html.escape(tool['h1'])}</h1>
    <p>{html.escape(tool['intro'])}</p>
  </section>""",
                f"""  <section class="grid-2" aria-label="Automation Integrations">
    <article class="card">
      <span class="pill">Apify Flagship #1 · Hosted MCP</span>
      <h2 class="pane-title mt-xs">Connect Claude, Cursor &amp; Windsurf to Live API Changelog Monitor</h2>
      <p class="muted-small">Run semantic OpenAPI AST diffs plus RSS/Atom, GitHub Releases, and HTML changelog monitoring with ETag/304 caching via Hosted MCP.</p>
      <pre id="mcpSnippetCode" class="code-block mt-sm">{html.escape(mcp_snippet)}</pre>
      <div class="btn-group mt-sm">
        <button id="copyMcpSnippetBtn" class="btn btn-sm" type="button">Copy MCP Config</button>
        <a class="btn btn-primary btn-sm" href="https://apify.com/devpulse_labs/api-changelog-breaking-monitor" target="_blank" rel="sponsored noopener noreferrer">Open Apify Flagship #1 →</a>
        <a class="btn btn-sm" href="https://mcp.apify.com/?actors=devpulse_labs/api-changelog-breaking-monitor" target="_blank" rel="sponsored noopener noreferrer">Hosted MCP →</a>
      </div>
    </article>
    <article class="card">
      <span class="pill">CI/CD &amp; IDE Pro Guardrails</span>
      <h2 class="pane-title mt-xs">Automated PR Gate + DevPulse OpenAPI Guardian Pro</h2>
      <p class="muted-small">Block breaking API PRs automatically in GitHub Actions, or enforce OpenAPI 3.x diffs, CSP A+-F grading, and SARIF dossiers directly inside VS Code, Cursor &amp; Windsurf.</p>
      <pre id="ghActionCode" class="code-block mt-sm">{html.escape(gha_snippet)}</pre>
      <div class="btn-group mt-sm">
        <button id="copyGhActionBtn" class="btn btn-sm" type="button">Copy GitHub Action</button>
        <a class="btn btn-primary btn-sm" href="https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro" target="_blank" rel="sponsored noopener noreferrer">Get Guardian Pro ($29/$59) →</a>
        <a class="btn btn-sm" href="https://havsoul.gumroad.com/l/devpulse-all-access-bundle" target="_blank" rel="sponsored noopener noreferrer">All-Access Bundle ($99/$149) →</a>
      </div>
    </article>
  </section>""",
                render_ctas_section(cfg["featured_products"]),
            ]
        )

    return "\n".join(
        [
            f"""  <section class="hero">
    <h1>{html.escape(tool['h1'])}</h1>
    <p>{html.escape(tool['intro'])}</p>
  </section>""",
            render_workbench_html(tool["default_mode"]),
            render_ctas_section(cfg["featured_products"]),
            render_rules_matrix(),
        ]
    )


def build_info_pages(cfg: dict[str, Any]) -> dict[str, dict[str, str]]:
    site = cfg["site"]
    return {
        "about": {
            "title": f"About — {site['name']}",
            "description": "Architecture of DevPulse OpenAPI Diff Studio: deterministic browser-side OpenAPI 3.x, Swagger 2.0, JSON Schema, and Webhook Payload diffing.",
            "body": "\n".join(
                [
                    """  <section class="hero">
    <h1>About DevPulse OpenAPI Diff Studio</h1>
    <p>Built by DevPulse Labs for API platform engineers, backend developers, and technical product managers who need instant, trustworthy breaking-change verification without uploading confidential schemas to third-party servers.</p>
  </section>
  <section class="grid-3">
    <article class="card">
      <h2 class="pane-title">1. Deterministic Local Engine</h2>
      <p class="muted-small">Pure offline JavaScript resolves local JSON Pointer <code>$ref</code> links, flattens <code>allOf</code> compositions, and classifies contract regressions into <code>BREAKING</code>, <code>WARNING</code>, and <code>NON_BREAKING</code>.</p>
    </article>
    <article class="card">
      <h2 class="pane-title">2. Zero-Telemetry CSP Architecture</h2>
      <p class="muted-small">Zero external CDNs, zero Google Fonts, zero analytics pixels, and <code>connect-src 'none'</code> enforced in both HTML meta tags and Cloudflare <code>_headers</code>.</p>
    </article>
    <article class="card">
      <h2 class="pane-title">3. Seamless Upgrade Path</h2>
      <p class="muted-small">Move effortlessly from manual browser diffs to <a href="https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro" target="_blank" rel="sponsored noopener noreferrer">DevPulse Guardian Pro ($29/$59)</a>, <a href="https://apify.com/devpulse_labs/api-changelog-breaking-monitor" target="_blank" rel="sponsored noopener noreferrer">Apify Flagship #1 MCP</a>, or the <a href="https://havsoul.gumroad.com/l/devpulse-all-access-bundle" target="_blank" rel="sponsored noopener noreferrer">DevPulse All-Access Bundle ($99/$149)</a>.</p>
    </article>
  </section>""",
                    render_ctas_section(cfg["featured_products"]),
                ]
            ),
        },
        "privacy": {
            "title": f"Zero-Upload Privacy Policy — {site['name']}",
            "description": "Strict zero-upload, zero-telemetry privacy policy enforced by CSP default-src 'none' and connect-src 'none' on DevPulse OpenAPI Diff Studio.",
            "body": """  <section class="hero">
    <h1>Zero-Upload Privacy Policy</h1>
    <p>Your API specifications, internal JSON Schemas, and production webhook payloads never leave your browser tab.</p>
  </section>
  <section class="card">
    <h2 class="pane-title">Technical Guarantees</h2>
    <ul>
      <li><strong>Strict Content Security Policy:</strong> <code>default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; connect-src 'none'; base-uri 'self'; form-action 'self'</code>.</li>
      <li><strong>Zero Outbound Connections:</strong> No <code>fetch()</code>, <code>XMLHttpRequest</code>, <code>navigator.sendBeacon()</code>, or WebSocket calls exist anywhere in the codebase.</li>
      <li><strong>Local Storage Only for UI Theme:</strong> Only your Light/Dark theme preference is stored in <code>localStorage</code>; pasted API specs and payloads remain strictly ephemeral in memory.</li>
      <li><strong>Auditable Open Source:</strong> Inspect the full source on <a href="https://github.com/allengoldon/openapi-diff-studio" target="_blank" rel="noopener noreferrer">GitHub</a>.</li>
    </ul>
  </section>""",
        },
        "contact": {
            "title": f"Contact & Commercial Licensing — {site['name']}",
            "description": "Open issues on GitHub, upgrade to DevPulse Guardian Pro, run Apify Flagship #1 MCP, or license the DevPulse All-Access Bundle.",
            "body": "\n".join(
                [
                    """  <section class="hero">
    <h1>Contact, Support &amp; Pro Licensing</h1>
    <p>Need custom enterprise OpenAPI rules, white-label breaking-change reports, or 24/7 vendor API monitoring?</p>
  </section>
  <section class="card">
    <h2 class="pane-title">Direct Channels</h2>
    <ul>
      <li><strong>Bug Reports &amp; Feature Requests:</strong> <a href="https://github.com/allengoldon/openapi-diff-studio/issues" target="_blank" rel="noopener noreferrer">allengoldon/openapi-diff-studio Issues</a></li>
      <li><strong>DevPulse Guardian Pro ($29/$59):</strong> <a href="https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro" target="_blank" rel="sponsored noopener noreferrer">DevPulse MCP &amp; OpenAPI Guardian Pro</a></li>
      <li><strong>Apify Flagship #1 Cloud &amp; MCP:</strong> <a href="https://apify.com/devpulse_labs/api-changelog-breaking-monitor" target="_blank" rel="sponsored noopener noreferrer">api-changelog-breaking-monitor</a></li>
      <li><strong>All-Access B2B &amp; MCP Bundle ($99/$149):</strong> <a href="https://havsoul.gumroad.com/l/devpulse-all-access-bundle" target="_blank" rel="sponsored noopener noreferrer">DevPulse All-Access Bundle</a></li>
    </ul>
  </section>""",
                    render_ctas_section(cfg["featured_products"]),
                ]
            ),
        },
    }


def build_site(project_root: Path = PROJECT_ROOT) -> dict[str, Any]:
    cfg = json.loads((project_root / "config" / "site_config.json").read_text(encoding="utf-8"))
    site = cfg["site"]
    base_url = site["base_url"].rstrip("/")

    dist = project_root / "dist"
    if dist.exists():
        shutil.rmtree(dist)
    dist.mkdir(parents=True, exist_ok=True)

    # Copy static assets
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    write_text(dist / ".nojekyll", "")
    shutil.copy2(project_root / "src" / "css" / "styles.css", dist / "assets" / "styles.css")
    shutil.copy2(project_root / "src" / "js" / "diff-engine.js", dist / "assets" / "diff-engine.js")
    shutil.copy2(project_root / "src" / "js" / "app.js", dist / "assets" / "app.js")
    shutil.copy2(project_root / "src" / "assets" / "icon.svg", dist / "assets" / "icon.svg")

    # _headers for Cloudflare Pages / static hosts
    headers_txt = (
        "/*\n"
        f"  Content-Security-Policy: {site['csp']}\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Referrer-Policy: no-referrer\n"
        "  Permissions-Policy: camera=(), microphone=(), geolocation=()\n"
    )
    write_text(dist / "_headers", headers_txt)

    # Relative subpath-safe webmanifest
    manifest_obj = {
        "name": site["name"],
        "short_name": site["short_name"],
        "description": site["tagline"],
        "start_url": "./",
        "display": "standalone",
        "background_color": "#f8fafc",
        "theme_color": "#0f766e",
        "icons": [
            {
                "src": "assets/icon.svg",
                "sizes": "any",
                "type": "image/svg+xml",
                "purpose": "any",
            }
        ],
    }
    write_text(dist / "manifest.webmanifest", json.dumps(manifest_obj, indent=2) + "\n")

    sitemap_urls: list[str] = []

    # 1. Home page
    home_canonical = canonical_for(base_url, [])
    home_ld = [
        {
            "@context": "https://schema.org",
            "@type": "WebApplication",
            "name": site["name"],
            "url": home_canonical,
            "applicationCategory": "DeveloperApplication",
            "operatingSystem": "Any",
            "description": site["tagline"],
            "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
            "publisher": {"@type": "Organization", "name": site["author"]},
        }
    ]
    write_text(
        dist / "index.html",
        render_shell(
            cfg=cfg,
            current_parts=[],
            body_attr="home",
            title=f"{site['name']} — OpenAPI 3.x, JSON Schema & Webhook Breaking-Change Checker",
            description=site["tagline"],
            canonical_url=home_canonical,
            json_ld_blocks=home_ld,
            body_html=build_home_body(cfg),
        ),
    )
    sitemap_urls.append(home_canonical)

    # 2. Tool sub-pages
    for tool in cfg["tools"]:
        parts = ["tools", tool["slug"]]
        canon = canonical_for(base_url, parts)
        tool_ld = [
            {
                "@context": "https://schema.org",
                "@type": "SoftwareApplication",
                "name": tool["seo_title"],
                "url": canon,
                "applicationCategory": "DeveloperApplication",
                "operatingSystem": "Any",
                "description": tool["description"],
                "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
            }
        ]
        write_text(
            dist / "tools" / tool["slug"] / "index.html",
            render_shell(
                cfg=cfg,
                current_parts=parts,
                body_attr=tool["tab_id"],
                title=f"{tool['seo_title']} — {site['name']}",
                description=tool["description"],
                canonical_url=canon,
                json_ld_blocks=tool_ld,
                body_html=build_tool_page_body(cfg, tool),
            ),
        )
        sitemap_urls.append(canon)

    # 3. Info pages
    info_pages = build_info_pages(cfg)
    for slug, pdata in info_pages.items():
        parts = [slug]
        canon = canonical_for(base_url, parts)
        info_ld = [
            {
                "@context": "https://schema.org",
                "@type": "WebPage",
                "name": pdata["title"],
                "url": canon,
                "description": pdata["description"],
            }
        ]
        write_text(
            dist / slug / "index.html",
            render_shell(
                cfg=cfg,
                current_parts=parts,
                body_attr="info",
                title=pdata["title"],
                description=pdata["description"],
                canonical_url=canon,
                json_ld_blocks=info_ld,
                body_html=pdata["body"],
            ),
        )
        sitemap_urls.append(canon)

    # 4. 404.html (subpath-safe relative links)
    not_found_body = """  <section class="hero">
    <h1>404 — Page Not Found</h1>
    <p>The requested OpenAPI Diff Studio route does not exist. Jump back to one of our zero-upload diff tools below.</p>
    <div class="btn-group">
      <a class="btn btn-primary" href="./">Return to Diff Studio</a>
      <a class="btn" href="tools/openapi-breaking-diff/">OpenAPI 3.x Diff</a>
      <a class="btn" href="tools/json-schema-webhook-diff/">JSON Schema &amp; Webhook Diff</a>
      <a class="btn" href="tools/ci-cd-mcp-automation/">24/7 CI/CD &amp; MCP</a>
    </div>
  </section>"""
    write_text(
        dist / "404.html",
        render_shell(
            cfg=cfg,
            current_parts=[],
            body_attr="404",
            title=f"Page Not Found — {site['name']}",
            description="Page not found on DevPulse OpenAPI Diff Studio. Return to our zero-upload OpenAPI, JSON Schema, and Webhook payload diff checker.",
            canonical_url=home_canonical,
            json_ld_blocks=[],
            body_html=not_found_body,
        ),
    )

    # 5. sitemap.xml, robots.txt, llms.txt
    sitemap_entries = "\n".join(f"  <url><loc>{html.escape(u)}</loc></url>" for u in sitemap_urls)
    write_text(
        dist / "sitemap.xml",
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{sitemap_entries}\n"
        "</urlset>\n",
    )

    robots_content = (
        f"# {site['name']} — AI Search & Crawler Policy\n"
        f"# LLMs index: {base_url}/llms.txt\n\n"
        "User-agent: *\nAllow: /\n\n"
        "User-agent: OAI-SearchBot\nAllow: /\n\n"
        "User-agent: ChatGPT-User\nAllow: /\n\n"
        "User-agent: PerplexityBot\nAllow: /\n\n"
        "User-agent: Claude-SearchBot\nAllow: /\n\n"
        f"Sitemap: {base_url}/sitemap.xml\n"
    )
    write_text(dist / "robots.txt", robots_content)

    llms_content = (
        f"# {site['name']}\n\n"
        f"> {site['tagline']}. 100% browser-local execution with strict default-src 'none'; connect-src 'none' CSP.\n\n"
        "## Interactive Zero-Upload Tools\n\n"
        f"- [OpenAPI 3.x & Swagger 2.0 Breaking-Change Checker]({base_url}/tools/openapi-breaking-diff/): Detect endpoint removals, new required parameters/fields, enum narrowing, and response property deletions.\n"
        f"- [JSON Schema & Webhook Payload Diff]({base_url}/tools/json-schema-webhook-diff/): Compare Draft-07/2020-12 JSON Schemas or live webhook payloads with volatile key filtering and BREAKING-CHANGES.md export.\n"
        f"- [24/7 CI/CD & MCP Automation Guide]({base_url}/tools/ci-cd-mcp-automation/): Ready-to-copy Hosted MCP config and GitHub Actions workflow.\n\n"
        "## Commercial DevPulse Ecosystem\n\n"
        "- [DevPulse MCP & OpenAPI Guardian Pro ($29/$59)](https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro): VS Code/Cursor/Windsurf OpenAPI 3.x breaking-change diagnostics, CSP A+-F packs, and SARIF/HTML PR dossiers.\n"
        "- [API Changelog & Breaking Monitor MCP (Apify Flagship #1)](https://apify.com/devpulse_labs/api-changelog-breaking-monitor): Hosted MCP & 24/7 cloud monitor for OpenAPI specs, GitHub Releases, and RSS/HTML changelogs.\n"
        "- [DevPulse All-Access B2B & MCP Bundle ($99 Solo / $149 Agency)](https://havsoul.gumroad.com/l/devpulse-all-access-bundle): Complete source code for all DevPulse kits + Unified Runner + All Apify MCP bridges.\n"
        "- [DevPulse AI-Ready PR Gate (Free GitHub Action)](https://github.com/allengoldon/devpulse-ai-ready-pr-gate): Zero-dependency Python 3.9+ composite action for PR OpenAPI diffs and security headers.\n"
    )
    write_text(dist / "llms.txt", llms_content)

    # 6. build-manifest.json
    file_hashes: dict[str, str] = {}
    for file_path in sorted(dist.rglob("*")):
        if file_path.is_file():
            rel = str(file_path.relative_to(dist)).replace("\\", "/")
            file_hashes[rel] = hashlib.sha256(file_path.read_bytes()).hexdigest()

    html_count = len(list(dist.rglob("*.html")))
    build_manifest = {
        "name": site["name"],
        "base_url": base_url,
        "built_at": datetime.now(timezone.utc).isoformat(),
        "page_count": html_count,
        "file_count": len(file_hashes),
        "files": file_hashes,
    }
    write_text(dist / "build-manifest.json", json.dumps(build_manifest, indent=2) + "\n")
    return build_manifest


def sync_dist_to_root(project_root: Path = PROJECT_ROOT) -> list[str]:
    dist = project_root / "dist"
    synced: list[str] = []
    for fname in SYNC_ROOT_FILES:
        src = dist / fname
        if src.is_file():
            shutil.copy2(src, project_root / fname)
            synced.append(fname)
    for dname in SYNC_ROOT_DIRS:
        src_dir = dist / dname
        dst_dir = project_root / dname
        if dst_dir.exists():
            shutil.rmtree(dst_dir)
        if src_dir.is_dir():
            shutil.copytree(src_dir, dst_dir)
            synced.append(dname)
    return synced


def main() -> int:
    info = build_site(PROJECT_ROOT)
    synced = sync_dist_to_root(PROJECT_ROOT)
    print(f"Built {info['page_count']} HTML pages ({info['file_count']} files); synced {len(synced)} entries to root.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
