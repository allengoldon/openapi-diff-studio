# DevPulse OpenAPI Diff Studio

**100% Zero-Upload OpenAPI 3.x / Swagger 2.0, JSON Schema & Webhook Payload Breaking-Change Diff Studio (`connect-src 'none'`)**

- **Live Web App**: [https://allengoldon.github.io/openapi-diff-studio/](https://allengoldon.github.io/openapi-diff-studio/)
- **Privacy Guarantee**: Strict `default-src 'none'; connect-src 'none'` CSP — all JSON/YAML parsing, `$ref` resolution, `allOf` flattening, and breaking-change detection execute locally inside your browser.

## Capabilities

1. **OpenAPI 3.x & Swagger 2.0 Breaking-Change Diff**: Detects endpoint/method removals, new required parameters or optional→required flips, request body requiredness, new required properties, enum narrowing, constraint tightening, response property deletions, and response enum widening.
2. **Standalone JSON Schema Diff (Draft-07 / 2020-12)**: Resolves `#/$defs/*` and `#/definitions/*` `$ref` pointers and checks `required[]`, `enum`, `additionalProperties`, and min/max bounds.
3. **JSON & Webhook Payload Diff**: Deep JSONPath diff with configurable volatile key filtering (`timestamp`, `created_at`, `request_id`, `trace_id`, `event_id`).
4. **Downloadable Release Artifacts**: One-click `BREAKING-CHANGES.md` changelog (with SemVer bump recommendation) and `openapi-diff-report.json`.

## DevPulse Ecosystem Upgrade Path

- **VS Code & OpenAPI Pro Kit ($29 / $59)**: [DevPulse MCP & OpenAPI Guardian Pro](https://havsoul.gumroad.com/l/devpulse-mcp-openapi-guardian-pro) — OpenAPI 3.x breaking-change diagnostics, CSP A+-F remediation packs, 24 MCP presets, and SARIF/HTML PR dossiers.
- **Apify Flagship #1 (24/7 Cloud & Hosted MCP)**: [API Changelog & Breaking Monitor MCP](https://apify.com/devpulse_labs/api-changelog-breaking-monitor) ([Hosted MCP](https://mcp.apify.com/?actors=devpulse_labs/api-changelog-breaking-monitor) · [GitHub](https://github.com/allengoldon/api-changelog-breaking-monitor)).
- **DevPulse All-Access Bundle ($99 Solo / $149 Agency)**: [All-Access B2B & MCP Bundle](https://havsoul.gumroad.com/l/devpulse-all-access-bundle).

## Build & Test

```bash
python3 -B scripts/build_site.py
python3 -B -m unittest discover -s tests -v
```
