/*
 * Pure JS Unit Tests for OpenApiDiffStudioEngine (runs in macOS jsc & Node.js)
 */
(function () {
  "use strict";

  var Engine = globalThis.OpenApiDiffStudioEngine;
  if (!Engine) {
    throw new Error("OpenApiDiffStudioEngine is not loaded");
  }

  function assert(cond, msg) {
    if (!cond) {
      throw new Error("ASSERTION FAILED: " + msg);
    }
  }

  function hasRule(res, rule, severity) {
    return res.changes.some(function (c) {
      return c.rule === rule && (!severity || c.severity === severity);
    });
  }

  // Test 1: OpenAPI 3.0 preset breaking changes + markdown output
  (function testOpenApi3BreakingChanges() {
    var s = Engine.samples.openapi;
    var res = Engine.runDiff(JSON.stringify(s.oldSpec), JSON.stringify(s.newSpec), { mode: "auto" });
    assert(res.ok === true, "OpenAPI 3.0 diff should succeed");
    assert(res.mode === "openapi", "Auto-detect should choose openapi mode");
    assert(res.verdict === "BREAKING_CHANGES_DETECTED", "Expected BREAKING_CHANGES_DETECTED");
    assert(res.semverRecommendation === "MAJOR", "Expected MAJOR semver bump");
    assert(hasRule(res, "ENDPOINT_REMOVED", "BREAKING"), "Should detect ENDPOINT_REMOVED");
    assert(hasRule(res, "ENDPOINT_ADDED", "NON_BREAKING"), "Should detect ENDPOINT_ADDED");
    assert(hasRule(res, "PARAM_BECAME_REQUIRED", "BREAKING"), "Should detect PARAM_BECAME_REQUIRED");
    assert(hasRule(res, "PARAM_REQUIRED_ADDED", "BREAKING"), "Should detect PARAM_REQUIRED_ADDED");
    assert(hasRule(res, "REQ_REQUIRED_PROP_ADDED", "BREAKING"), "Should detect REQ_REQUIRED_PROP_ADDED");
    assert(hasRule(res, "REQ_ENUM_NARROWED", "BREAKING"), "Should detect REQ_ENUM_NARROWED");
    assert(hasRule(res, "CONSTRAINT_MIN_TIGHTENED", "BREAKING"), "Should detect CONSTRAINT_MIN_TIGHTENED");
    assert(hasRule(res, "RES_PROP_REMOVED", "BREAKING"), "Should detect RES_PROP_REMOVED");
    assert(hasRule(res, "RES_ENUM_WIDENED", "BREAKING"), "Should detect RES_ENUM_WIDENED");
    assert(hasRule(res, "RES_PROP_ADDED", "NON_BREAKING"), "Should detect RES_PROP_ADDED");
    assert(res.markdown.indexOf("## Breaking Changes") !== -1, "Markdown should include Breaking Changes heading");
  })();

  // Test 2: Swagger 2.0 preset with #/definitions/$ref
  (function testSwagger2Diff() {
    var s = Engine.samples.swagger2;
    var res = Engine.runDiff(s.oldSpec, s.newSpec, { mode: "auto" });
    assert(res.ok === true, "Swagger 2.0 diff should succeed");
    assert(res.mode === "openapi", "Swagger 2.0 should map to openapi mode");
    assert(hasRule(res, "REQ_REQUIRED_PROP_ADDED", "BREAKING"), "Swagger 2.0 body new required prop");
    assert(hasRule(res, "REQ_ENUM_NARROWED", "BREAKING"), "Swagger 2.0 body enum narrowed");
    assert(hasRule(res, "RES_PROP_REMOVED", "BREAKING"), "Swagger 2.0 201 response prop removed");
    assert(hasRule(res, "RES_PROP_ADDED", "NON_BREAKING"), "Swagger 2.0 201 response prop added");
  })();

  // Test 3: YAML subset parsing + allOf flattening
  (function testYamlAndAllOf() {
    var oldYaml = [
      "openapi: 3.0.1",
      "info:",
      "  title: YAML Demo",
      "  version: 1.0.0",
      "paths:",
      "  /users:",
      "    get:",
      "      responses:",
      "        '200':",
      "          description: OK",
      "          content:",
      "            application/json:",
      "              schema:",
      "                allOf:",
      "                  - $ref: '#/components/schemas/BaseUser'",
      "                  - type: object",
      "                    properties:",
      "                      role:",
      "                        type: string",
      "components:",
      "  schemas:",
      "    BaseUser:",
      "      type: object",
      "      properties:",
      "        id:",
      "          type: string",
      "        legacy_handle:",
      "          type: string"
    ].join("\n");

    var newYaml = [
      "openapi: 3.0.1",
      "info:",
      "  title: YAML Demo",
      "  version: 2.0.0",
      "paths:",
      "  /users:",
      "    get:",
      "      deprecated: true",
      "      responses:",
      "        '200':",
      "          description: OK",
      "          content:",
      "            application/json:",
      "              schema:",
      "                allOf:",
      "                  - $ref: '#/components/schemas/BaseUser'",
      "                  - type: object",
      "                    properties:",
      "                      role:",
      "                        type: string",
      "components:",
      "  schemas:",
      "    BaseUser:",
      "      type: object",
      "      properties:",
      "        id:",
      "          type: string"
    ].join("\n");

    var res = Engine.runDiff(oldYaml, newYaml, { mode: "auto" });
    assert(res.ok === true, "YAML OpenAPI diff should succeed: " + (res.error || ""));
    assert(res.oldFormat === "yaml" && res.newFormat === "yaml", "Format should detect yaml");
    assert(hasRule(res, "OPERATION_DEPRECATED", "WARNING"), "Should detect deprecated operation");
    assert(hasRule(res, "RES_PROP_REMOVED", "BREAKING"), "Should detect legacy_handle removal inside allOf $ref");
  })();

  // Test 4: Standalone JSON Schema Diff (#/$defs resolution + bounds + additionalProperties)
  (function testJsonSchemaDiff() {
    var s = Engine.samples.jsonSchema;
    var res = Engine.runDiff(JSON.stringify(s.oldSpec), JSON.stringify(s.newSpec), { mode: "auto" });
    assert(res.ok === true, "JSON Schema diff should succeed");
    assert(res.mode === "json_schema", "Auto-detect should choose json_schema mode");
    assert(hasRule(res, "SCHEMA_PROP_REMOVED", "BREAKING"), "Should detect legacy_promo_tag removal");
    assert(hasRule(res, "SCHEMA_PROP_BECAME_REQUIRED", "BREAKING"), "Should detect coupon_code became required");
    assert(hasRule(res, "SCHEMA_REQUIRED_PROP_ADDED", "BREAKING"), "Should detect tax_jurisdiction / unit_price_cents required addition");
    assert(hasRule(res, "SCHEMA_ENUM_NARROWED", "BREAKING"), "Should detect currency enum narrowing");
    assert(hasRule(res, "ADDITIONAL_PROPS_DISALLOWED", "BREAKING"), "Should detect additionalProperties=false");
    assert(hasRule(res, "CONSTRAINT_MINLENGTH_TIGHTENED", "BREAKING"), "Should detect minLength tightened");
  })();

  // Test 5: Webhook JSON Payload Diff with volatile key filtering
  (function testWebhookPayloadDiff() {
    var s = Engine.samples.webhook;
    var resFiltered = Engine.runDiff(JSON.stringify(s.oldSpec), JSON.stringify(s.newSpec), {
      mode: "auto",
      ignoreVolatile: true
    });
    assert(resFiltered.ok === true, "Webhook diff should succeed");
    assert(resFiltered.mode === "webhook", "Auto-detect should choose webhook mode");
    assert(resFiltered.ignoredVolatileKeysCount === 2, "Should ignore request_id and timestamp");
    assert(hasRule(resFiltered, "PAYLOAD_TYPE_CHANGED", "BREAKING"), "amount_paid number->string should be BREAKING");
    assert(hasRule(resFiltered, "PAYLOAD_KEY_REMOVED", "BREAKING"), "legacy_billing_ref removed should be BREAKING");
    assert(hasRule(resFiltered, "PAYLOAD_KEY_ADDED", "NON_BREAKING"), "tax_exempt_status added should be NON_BREAKING");

    var resUnfiltered = Engine.diffPayloads(s.oldSpec, s.newSpec, { ignoreVolatile: false });
    assert(resUnfiltered.ignoredVolatileKeysCount === 0, "Unfiltered mode should ignore 0 keys");
    assert(resUnfiltered.summary.total > resFiltered.summary.total, "Unfiltered should report extra volatile diffs");
  })();

  // Test 6: Circular $ref resilience
  (function testCircularRefSafety() {
    var circularSpec = {
      openapi: "3.0.3",
      info: { title: "Tree", version: "1.0.0" },
      paths: {
        "/nodes": {
          get: {
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Node" }
                  }
                }
              }
            }
          }
        }
      },
      components: {
        schemas: {
          Node: {
            type: "object",
            properties: {
              name: { type: "string" },
              parent: { $ref: "#/components/schemas/Node" }
            }
          }
        }
      }
    };
    var res = Engine.diffOpenApiSpecs(circularSpec, circularSpec);
    assert(res.ok === true && res.summary.total === 0, "Circular $ref identical specs should yield 0 changes cleanly");
  })();

  print("ALL_JS_TESTS_PASSED=6");
})();
