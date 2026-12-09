/*
 * DevPulse OpenAPI Diff Studio — Core Breaking-Change & Payload Diff Engine
 * 100% Pure Offline JavaScript (Browser + macOS jsc + Node.js compatible)
 * Zero external network calls, zero telemetry, zero dynamic eval.
 */
(function (root) {
  "use strict";

  var HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head", "trace"];
  var DEFAULT_VOLATILE_KEYS = [
    "timestamp",
    "created_at",
    "updated_at",
    "request_id",
    "trace_id",
    "event_id",
    "idempotency_key"
  ];
  var MAX_REF_DEPTH = 16;

  function isPlainObject(val) {
    return val !== null && typeof val === "object" && !Array.isArray(val);
  }

  function cloneValue(val) {
    if (Array.isArray(val)) {
      return val.map(cloneValue);
    }
    if (isPlainObject(val)) {
      var out = {};
      var keys = Object.keys(val);
      for (var i = 0; i < keys.length; i++) {
        out[keys[i]] = cloneValue(val[keys[i]]);
      }
      return out;
    }
    return val;
  }

  function sortedUnique(arr) {
    var seen = {};
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var s = String(arr[i]);
      if (!seen[s]) {
        seen[s] = true;
        out.push(s);
      }
    }
    return out;
  }

  function decodePointerSegment(seg) {
    return seg.replace(/~1/g, "/").replace(/~0/g, "~");
  }

  function lookupJsonPointer(doc, pointer) {
    if (typeof pointer !== "string" || pointer.charAt(0) !== "#") {
      return undefined;
    }
    if (pointer === "#" || pointer === "#/") {
      return doc;
    }
    var parts = pointer.slice(2).split("/");
    var cur = doc;
    for (var i = 0; i < parts.length; i++) {
      var key = decodePointerSegment(parts[i]);
      if (Array.isArray(cur)) {
        var idx = parseInt(key, 10);
        if (isNaN(idx) || idx < 0 || idx >= cur.length) {
          return undefined;
        }
        cur = cur[idx];
      } else if (isPlainObject(cur) && Object.prototype.hasOwnProperty.call(cur, key)) {
        cur = cur[key];
      } else {
        return undefined;
      }
    }
    return cur;
  }

  // ---------------------------------------------------------------------------
  // 1. JSON + Subset YAML Parser
  // ---------------------------------------------------------------------------
  function stripYamlComment(line) {
    var inSingle = false;
    var inDouble = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
      } else if (ch === '"' && !inSingle && (i === 0 || line.charAt(i - 1) !== "\\")) {
        inDouble = !inDouble;
      } else if (ch === "#" && !inSingle && !inDouble) {
        if (i === 0 || /\s/.test(line.charAt(i - 1))) {
          return line.slice(0, i);
        }
      }
    }
    return line;
  }

  function parseYamlScalar(raw) {
    var s = raw.trim();
    if (s === "" || s === "null" || s === "~") {
      return null;
    }
    if (s === "true") {
      return true;
    }
    if (s === "false") {
      return false;
    }
    if (/^-?\d+(?:\.\d+)?$/.test(s)) {
      return Number(s);
    }
    if ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'")) {
      if (s.charAt(0) === '"') {
        try {
          return JSON.parse(s);
        } catch (_e) {
          return s.slice(1, -1);
        }
      }
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if ((s.charAt(0) === "[" && s.charAt(s.length - 1) === "]") ||
        (s.charAt(0) === "{" && s.charAt(s.length - 1) === "}")) {
      try {
        return JSON.parse(s);
      } catch (_e2) {
        // Fallback for unquoted inline YAML arrays like [read, write]
        if (s.charAt(0) === "[" && s.charAt(s.length - 1) === "]") {
          var inner = s.slice(1, -1).trim();
          if (!inner) {
            return [];
          }
          return inner.split(",").map(function (item) {
            return parseYamlScalar(item);
          });
        }
      }
    }
    return s;
  }

  function splitKeyValue(text) {
    var inSingle = false;
    var inDouble = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
      } else if (ch === '"' && !inSingle && (i === 0 || text.charAt(i - 1) !== "\\")) {
        inDouble = !inDouble;
      } else if (ch === ":" && !inSingle && !inDouble) {
        var next = i + 1 < text.length ? text.charAt(i + 1) : "";
        if (next === "" || next === " " || next === "\t") {
          var rawKey = text.slice(0, i).trim();
          if ((rawKey.charAt(0) === '"' && rawKey.charAt(rawKey.length - 1) === '"') ||
              (rawKey.charAt(0) === "'" && rawKey.charAt(rawKey.length - 1) === "'")) {
            rawKey = rawKey.slice(1, -1);
          }
          return {
            key: rawKey,
            val: text.slice(i + 1).trim()
          };
        }
      }
    }
    return null;
  }

  function parseSimpleYaml(yamlText) {
    var rawLines = String(yamlText || "").replace(/\r\n/g, "\n").split("\n");
    var tokens = [];
    for (var i = 0; i < rawLines.length; i++) {
      var cleaned = stripYamlComment(rawLines[i]).replace(/\s+$/, "");
      if (!cleaned.trim() || cleaned.trim() === "---" || cleaned.trim() === "...") {
        continue;
      }
      var indentMatch = /^(\s*)/.exec(cleaned);
      var indent = indentMatch ? indentMatch[1].length : 0;
      tokens.push({
        lineNo: i + 1,
        indent: indent,
        text: cleaned.trim()
      });
    }
    if (tokens.length === 0) {
      throw new Error("Empty YAML input");
    }

    function parseBlock(startIdx, minIndent) {
      if (startIdx >= tokens.length) {
        return { value: null, nextIdx: startIdx };
      }
      var first = tokens[startIdx];
      if (first.text.indexOf("- ") === 0 || first.text === "-") {
        return parseSequence(startIdx, first.indent);
      }
      return parseMapping(startIdx, first.indent);
    }

    function parseSequence(startIdx, seqIndent) {
      var arr = [];
      var idx = startIdx;
      while (idx < tokens.length) {
        var tok = tokens[idx];
        if (tok.indent < seqIndent) {
          break;
        }
        if (tok.indent > seqIndent) {
          break;
        }
        if (tok.text !== "-" && tok.text.indexOf("- ") !== 0) {
          break;
        }
        var rest = tok.text === "-" ? "" : tok.text.slice(2).trim();
        if (!rest) {
          if (idx + 1 < tokens.length && tokens[idx + 1].indent > seqIndent) {
            var child = parseBlock(idx + 1, tokens[idx + 1].indent);
            arr.push(child.value);
            idx = child.nextIdx;
          } else {
            arr.push(null);
            idx += 1;
          }
          continue;
        }
        var kv = splitKeyValue(rest);
        if (kv) {
          var itemObj = {};
          var itemIndent = seqIndent + 2;
          if (kv.val === "" || kv.val === "|" || kv.val === ">") {
            if (idx + 1 < tokens.length && tokens[idx + 1].indent > seqIndent) {
              var sub = parseBlock(idx + 1, tokens[idx + 1].indent);
              itemObj[kv.key] = sub.value;
              idx = sub.nextIdx;
            } else {
              itemObj[kv.key] = null;
              idx += 1;
            }
          } else {
            itemObj[kv.key] = parseYamlScalar(kv.val);
            idx += 1;
          }
          if (idx < tokens.length && tokens[idx].indent >= itemIndent &&
              tokens[idx].text !== "-" && tokens[idx].text.indexOf("- ") !== 0) {
            var more = parseMapping(idx, tokens[idx].indent);
            var moreKeys = Object.keys(more.value);
            for (var k = 0; k < moreKeys.length; k++) {
              itemObj[moreKeys[k]] = more.value[moreKeys[k]];
            }
            idx = more.nextIdx;
          }
          arr.push(itemObj);
        } else {
          arr.push(parseYamlScalar(rest));
          idx += 1;
        }
      }
      return { value: arr, nextIdx: idx };
    }

    function parseMapping(startIdx, mapIndent) {
      var obj = {};
      var idx = startIdx;
      while (idx < tokens.length) {
        var tok = tokens[idx];
        if (tok.indent < mapIndent) {
          break;
        }
        if (tok.indent > mapIndent) {
          break;
        }
        if (tok.text === "-" || tok.text.indexOf("- ") === 0) {
          break;
        }
        var kv = splitKeyValue(tok.text);
        if (!kv) {
          throw new Error("YAML syntax error on line " + tok.lineNo + ": " + tok.text);
        }
        if (kv.val === "|" || kv.val === ">") {
          var blockLines = [];
          var j = idx + 1;
          var baseBlockIndent = j < tokens.length ? tokens[j].indent : mapIndent + 2;
          while (j < tokens.length && tokens[j].indent >= baseBlockIndent && tokens[j].indent > mapIndent) {
            blockLines.push(tokens[j].text);
            j += 1;
          }
          obj[kv.key] = blockLines.join(kv.val === "|" ? "\n" : " ");
          idx = j;
        } else if (kv.val === "") {
          if (idx + 1 < tokens.length && tokens[idx + 1].indent > mapIndent) {
            var child = parseBlock(idx + 1, tokens[idx + 1].indent);
            obj[kv.key] = child.value;
            idx = child.nextIdx;
          } else {
            obj[kv.key] = {};
            idx += 1;
          }
        } else {
          obj[kv.key] = parseYamlScalar(kv.val);
          idx += 1;
        }
      }
      return { value: obj, nextIdx: idx };
    }

    var parsed = parseBlock(0, tokens[0].indent);
    return parsed.value;
  }

  function parseSpecText(input) {
    if (isPlainObject(input) || Array.isArray(input)) {
      return { ok: true, format: "object", value: cloneValue(input) };
    }
    var raw = String(input == null ? "" : input).trim();
    if (!raw) {
      return { ok: false, error: "Input is empty." };
    }
    try {
      var jsonVal = JSON.parse(raw);
      return { ok: true, format: "json", value: jsonVal };
    } catch (jsonErr) {
      if (raw.charAt(0) === "{" || raw.charAt(0) === "[") {
        return { ok: false, error: "Invalid JSON: " + jsonErr.message };
      }
      try {
        var yamlVal = parseSimpleYaml(raw);
        if (!isPlainObject(yamlVal) && !Array.isArray(yamlVal)) {
          return { ok: false, error: "YAML root must be an object or array." };
        }
        return { ok: true, format: "yaml", value: yamlVal };
      } catch (yamlErr) {
        return { ok: false, error: "Invalid JSON/YAML: " + yamlErr.message };
      }
    }
  }

  function detectDocumentKind(doc) {
    if (!isPlainObject(doc)) {
      return "json_payload";
    }
    if (typeof doc.openapi === "string" && doc.openapi.indexOf("3.") === 0) {
      return "openapi_3";
    }
    if (doc.swagger === "2.0") {
      return "swagger_2";
    }
    if (
      typeof doc.$schema === "string" ||
      isPlainObject(doc.properties) ||
      Array.isArray(doc.required) ||
      isPlainObject(doc.$defs) ||
      isPlainObject(doc.definitions) ||
      (typeof doc.type === "string" && (doc.properties || doc.items || doc.enum || doc.allOf || doc.oneOf || doc.anyOf))
    ) {
      return "json_schema";
    }
    return "json_payload";
  }

  // ---------------------------------------------------------------------------
  // 2. Local $ref & allOf Schema Resolution
  // ---------------------------------------------------------------------------
  function resolveObjectNode(doc, node, visited, depth) {
    if (!isPlainObject(node)) {
      return node;
    }
    var currentDepth = depth || 0;
    if (currentDepth > MAX_REF_DEPTH) {
      return node;
    }
    var seen = visited || {};
    if (typeof node.$ref === "string") {
      var ref = node.$ref;
      if (seen[ref]) {
        return { $circularRef: ref };
      }
      var target = lookupJsonPointer(doc, ref);
      if (!isPlainObject(target)) {
        return node;
      }
      var nextSeen = {};
      var seenKeys = Object.keys(seen);
      for (var i = 0; i < seenKeys.length; i++) {
        nextSeen[seenKeys[i]] = true;
      }
      nextSeen[ref] = true;
      var resolvedTarget = resolveObjectNode(doc, target, nextSeen, currentDepth + 1);
      // Merge sibling annotations if present (OpenAPI 3.1 / JSON Schema 2020-12)
      var merged = cloneValue(resolvedTarget);
      var nodeKeys = Object.keys(node);
      for (var j = 0; j < nodeKeys.length; j++) {
        var nk = nodeKeys[j];
        if (nk !== "$ref" && !Object.prototype.hasOwnProperty.call(merged, nk)) {
          merged[nk] = cloneValue(node[nk]);
        }
      }
      return merged;
    }
    return node;
  }

  function normalizeSchema(doc, rawSchema, visited, depth) {
    var currentDepth = depth || 0;
    if (!isPlainObject(rawSchema) || currentDepth > MAX_REF_DEPTH) {
      return {};
    }
    var resolved = resolveObjectNode(doc, rawSchema, visited, currentDepth);
    if (!isPlainObject(resolved)) {
      return {};
    }
    if (!Array.isArray(resolved.allOf) || resolved.allOf.length === 0) {
      return resolved;
    }
    var combined = cloneValue(resolved);
    delete combined.allOf;
    combined.properties = isPlainObject(combined.properties) ? cloneValue(combined.properties) : {};
    combined.required = Array.isArray(combined.required) ? combined.required.slice() : [];

    for (var i = 0; i < resolved.allOf.length; i++) {
      var part = normalizeSchema(doc, resolved.allOf[i], visited, currentDepth + 1);
      if (part.type && !combined.type) {
        combined.type = part.type;
      }
      if (isPlainObject(part.properties)) {
        var pKeys = Object.keys(part.properties);
        for (var j = 0; j < pKeys.length; j++) {
          combined.properties[pKeys[j]] = part.properties[pKeys[j]];
        }
      }
      if (Array.isArray(part.required)) {
        for (var r = 0; r < part.required.length; r++) {
          combined.required.push(part.required[r]);
        }
      }
      if (Array.isArray(part.enum) && !Array.isArray(combined.enum)) {
        combined.enum = part.enum.slice();
      }
      if (part.items && !combined.items) {
        combined.items = part.items;
      }
      if (typeof part.additionalProperties === "boolean" && typeof combined.additionalProperties !== "boolean") {
        combined.additionalProperties = part.additionalProperties;
      }
    }
    combined.required = sortedUnique(combined.required);
    return combined;
  }

  function schemaTypeLabel(schema) {
    if (!isPlainObject(schema)) {
      return "any";
    }
    if (Array.isArray(schema.type)) {
      return schema.type.slice().sort().join(" | ");
    }
    if (typeof schema.type === "string") {
      return schema.type + (schema.nullable ? " | null" : "");
    }
    if (Array.isArray(schema.oneOf)) {
      return "oneOf(" + schema.oneOf.length + ")";
    }
    if (Array.isArray(schema.anyOf)) {
      return "anyOf(" + schema.anyOf.length + ")";
    }
    if (isPlainObject(schema.properties)) {
      return "object";
    }
    if (isPlainObject(schema.items)) {
      return "array";
    }
    return "any";
  }

  function isTypeCompatible(oldTypeLabel, newTypeLabel, direction) {
    if (oldTypeLabel === newTypeLabel) {
      return true;
    }
    if (oldTypeLabel === "any" || newTypeLabel === "any") {
      return true;
    }
    // integer -> number in response or request: widening integer to number in request is compatible; in response it can break int parsers
    if (direction === "request" && oldTypeLabel === "integer" && newTypeLabel === "number") {
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 3. Shared Schema Recursive Diff Engine (used by OpenAPI & JSON Schema modes)
  // ---------------------------------------------------------------------------
  function diffSchemaNodes(ctx) {
    var oldDoc = ctx.oldDoc;
    var newDoc = ctx.newDoc;
    var oldSchema = normalizeSchema(oldDoc, ctx.oldSchema, {}, 0);
    var newSchema = normalizeSchema(newDoc, ctx.newSchema, {}, 0);
    var direction = ctx.direction; // "request" | "response" | "contract"
    var loc = ctx.location;
    var changes = ctx.changes;
    var method = ctx.method || "-";
    var path = ctx.path || "$";
    var category = ctx.category || "Schema";
    var depth = ctx.depth || 0;

    if (depth > 12) {
      return;
    }
    if (oldSchema.$circularRef || newSchema.$circularRef) {
      return;
    }

    function pushChange(severity, rule, summary, oldVal, newVal, remediation) {
      changes.push({
        id: "CHG-" + String(changes.length + 1).padStart(3, "0"),
        severity: severity,
        rule: rule,
        category: category,
        method: method,
        path: path,
        location: loc,
        summary: summary,
        oldValue: oldVal == null ? "-" : String(oldVal),
        newValue: newVal == null ? "-" : String(newVal),
        remediation: remediation || ""
      });
    }

    // 1. Deprecation check
    if (!oldSchema.deprecated && newSchema.deprecated) {
      pushChange(
        "WARNING",
        "SCHEMA_FIELD_DEPRECATED",
        "Schema/field marked deprecated at " + loc,
        "deprecated: false",
        "deprecated: true",
        "Plan consumer migration away from deprecated field before next major release."
      );
    }

    // 2. Type compatibility check
    var oldType = schemaTypeLabel(oldSchema);
    var newType = schemaTypeLabel(newSchema);
    if (oldType !== newType && !isTypeCompatible(oldType, newType, direction)) {
      var typeRule =
        direction === "request"
          ? "REQ_TYPE_CHANGED"
          : direction === "response"
          ? "RES_TYPE_CHANGED"
          : "SCHEMA_TYPE_CHANGED";
      pushChange(
        "BREAKING",
        typeRule,
        "Incompatible type change at " + loc + " (" + oldType + " -> " + newType + ")",
        oldType,
        newType,
        "Preserve backward-compatible data type or introduce a new versioned field/endpoint."
      );
      return;
    }

    // 3. Response nullable widened
    if (direction === "response" && !oldSchema.nullable && newSchema.nullable) {
      pushChange(
        "WARNING",
        "RES_NULLABLE_ADDED",
        "Response field became nullable at " + loc,
        "nullable: false",
        "nullable: true",
        "Verify downstream clients handle null values safely."
      );
    }

    // 4. Enum comparison
    var oldEnum = Array.isArray(oldSchema.enum) ? oldSchema.enum.map(String) : null;
    var newEnum = Array.isArray(newSchema.enum) ? newSchema.enum.map(String) : null;
    if (oldEnum && newEnum) {
      var removedEnums = oldEnum.filter(function (v) { return newEnum.indexOf(v) === -1; });
      var addedEnums = newEnum.filter(function (v) { return oldEnum.indexOf(v) === -1; });

      if (removedEnums.length > 0) {
        var enumNarrowRule =
          direction === "request"
            ? "REQ_ENUM_NARROWED"
            : direction === "response"
            ? "RES_ENUM_NARROWED"
            : "SCHEMA_ENUM_NARROWED";
        var narrowSeverity = direction === "response" ? "NON_BREAKING" : "BREAKING";
        pushChange(
          narrowSeverity,
          enumNarrowRule,
          "Enum values removed at " + loc + ": [" + removedEnums.join(", ") + "]",
          oldEnum.join(", "),
          newEnum.join(", "),
          direction === "response"
            ? "Fewer response enum variants remain valid for existing consumers."
            : "Existing callers sending [" + removedEnums.join(", ") + "] will fail validation; keep legacy enum values or bump major version."
        );
      }

      if (addedEnums.length > 0) {
        var enumWidenRule =
          direction === "request"
            ? "REQ_ENUM_WIDENED"
            : direction === "response"
            ? "RES_ENUM_WIDENED"
            : "SCHEMA_ENUM_WIDENED";
        var widenSeverity = direction === "response" ? "BREAKING" : direction === "contract" ? "WARNING" : "NON_BREAKING";
        pushChange(
          widenSeverity,
          enumWidenRule,
          "New enum values added at " + loc + ": [" + addedEnums.join(", ") + "]",
          oldEnum.join(", "),
          newEnum.join(", "),
          direction === "response"
            ? "Strict consumer switch/enum parsers may throw on unexpected values [" + addedEnums.join(", ") + "]."
            : "Accepting additional enum inputs is backward compatible."
        );
      }
    } else if (!oldEnum && newEnum) {
      pushChange(
        direction === "response" ? "NON_BREAKING" : "BREAKING",
        direction === "response" ? "RES_ENUM_CONSTRAINED" : "REQ_ENUM_CONSTRAINED",
        "New enum constraint introduced at " + loc + " ([" + newEnum.join(", ") + "])",
        "unconstrained",
        newEnum.join(", "),
        "Previously accepted values outside the enum set will now be rejected."
      );
    }

    // 5. Numeric & string constraint tightening (for request & contract)
    if (direction !== "response") {
      if (typeof newSchema.minimum === "number" && (typeof oldSchema.minimum !== "number" || newSchema.minimum > oldSchema.minimum)) {
        pushChange(
          "BREAKING",
          "CONSTRAINT_MIN_TIGHTENED",
          "Minimum value tightened at " + loc + " (" + (oldSchema.minimum == null ? "none" : oldSchema.minimum) + " -> " + newSchema.minimum + ")",
          oldSchema.minimum == null ? "none" : oldSchema.minimum,
          newSchema.minimum,
          "Payloads below " + newSchema.minimum + " will be rejected."
        );
      }
      if (typeof newSchema.maximum === "number" && (typeof oldSchema.maximum !== "number" || newSchema.maximum < oldSchema.maximum)) {
        pushChange(
          "BREAKING",
          "CONSTRAINT_MAX_TIGHTENED",
          "Maximum value tightened at " + loc + " (" + (oldSchema.maximum == null ? "none" : oldSchema.maximum) + " -> " + newSchema.maximum + ")",
          oldSchema.maximum == null ? "none" : oldSchema.maximum,
          newSchema.maximum,
          "Payloads above " + newSchema.maximum + " will be rejected."
        );
      }
      if (typeof newSchema.minLength === "number" && (typeof oldSchema.minLength !== "number" || newSchema.minLength > oldSchema.minLength)) {
        pushChange(
          "BREAKING",
          "CONSTRAINT_MINLENGTH_TIGHTENED",
          "minLength tightened at " + loc + " (" + (oldSchema.minLength == null ? "none" : oldSchema.minLength) + " -> " + newSchema.minLength + ")",
          oldSchema.minLength == null ? "none" : oldSchema.minLength,
          newSchema.minLength,
          "Short strings previously accepted will now fail schema validation."
        );
      }
      if (typeof newSchema.maxLength === "number" && (typeof oldSchema.maxLength !== "number" || newSchema.maxLength < oldSchema.maxLength)) {
        pushChange(
          "BREAKING",
          "CONSTRAINT_MAXLENGTH_TIGHTENED",
          "maxLength tightened at " + loc + " (" + (oldSchema.maxLength == null ? "none" : oldSchema.maxLength) + " -> " + newSchema.maxLength + ")",
          oldSchema.maxLength == null ? "none" : oldSchema.maxLength,
          newSchema.maxLength,
          "Longer strings previously accepted will now fail validation."
        );
      }
      if (oldSchema.additionalProperties !== false && newSchema.additionalProperties === false) {
        pushChange(
          "BREAKING",
          "ADDITIONAL_PROPS_DISALLOWED",
          "additionalProperties set to false at " + loc,
          String(oldSchema.additionalProperties === undefined ? "allowed" : oldSchema.additionalProperties),
          "false",
          "Callers passing extra undocumented fields will receive 400 validation errors."
        );
      }
    }

    // 6. Object properties & required diff
    var oldProps = isPlainObject(oldSchema.properties) ? oldSchema.properties : {};
    var newProps = isPlainObject(newSchema.properties) ? newSchema.properties : {};
    var oldReq = Array.isArray(oldSchema.required) ? oldSchema.required : [];
    var newReq = Array.isArray(newSchema.required) ? newSchema.required : [];

    var allPropNames = sortedUnique(Object.keys(oldProps).concat(Object.keys(newProps)));
    for (var i = 0; i < allPropNames.length; i++) {
      var propName = allPropNames[i];
      var propLoc = loc + "." + propName;
      var inOld = Object.prototype.hasOwnProperty.call(oldProps, propName);
      var inNew = Object.prototype.hasOwnProperty.call(newProps, propName);
      var wasReq = oldReq.indexOf(propName) !== -1;
      var isReq = newReq.indexOf(propName) !== -1;

      if (inOld && !inNew) {
        if (direction === "response") {
          pushChange(
            "BREAKING",
            "RES_PROP_REMOVED",
            "Response field removed: " + propLoc,
            propName + " (" + schemaTypeLabel(normalizeSchema(oldDoc, oldProps[propName], {}, 0)) + ")",
            "removed",
            "Keep deprecated response field until consumers migrate, or bump major API version."
          );
        } else if (direction === "contract") {
          pushChange(
            "BREAKING",
            "SCHEMA_PROP_REMOVED",
            "Schema property removed: " + propLoc,
            propName,
            "removed",
            "Consumers or producers relying on '" + propName + "' will break."
          );
        } else {
          pushChange(
            "WARNING",
            "REQ_PROP_REMOVED",
            "Request field removed: " + propLoc,
            propName,
            "removed",
            "Verify server does not reject callers still sending '" + propName + "' (additionalProperties)."
          );
        }
      } else if (!inOld && inNew) {
        if (direction === "response") {
          pushChange(
            "NON_BREAKING",
            "RES_PROP_ADDED",
            "New response field added: " + propLoc,
            "absent",
            propName + " (" + schemaTypeLabel(normalizeSchema(newDoc, newProps[propName], {}, 0)) + ")",
            "Safe additive change unless strict additionalProperties=false is enforced on clients."
          );
        } else if (isReq) {
          pushChange(
            "BREAKING",
            direction === "contract" ? "SCHEMA_REQUIRED_PROP_ADDED" : "REQ_REQUIRED_PROP_ADDED",
            "New required field added: " + propLoc,
            "absent",
            propName + " (required)",
            "Make '" + propName + "' optional with a server default or bump major API version."
          );
        } else {
          pushChange(
            "NON_BREAKING",
            direction === "contract" ? "SCHEMA_OPTIONAL_PROP_ADDED" : "REQ_OPTIONAL_PROP_ADDED",
            "New optional field added: " + propLoc,
            "absent",
            propName + " (optional)",
            "Backward-compatible additive field."
          );
        }
      } else if (inOld && inNew) {
        if (!wasReq && isReq && direction !== "response") {
          pushChange(
            "BREAKING",
            direction === "contract" ? "SCHEMA_PROP_BECAME_REQUIRED" : "REQ_PROP_BECAME_REQUIRED",
            "Existing field changed from optional to required: " + propLoc,
            "optional",
            "required",
            "Existing integrations omitting '" + propName + "' will fail validation."
          );
        } else if (wasReq && !isReq && direction === "response") {
          pushChange(
            "WARNING",
            "RES_PROP_BECAME_OPTIONAL",
            "Response field changed from required to optional: " + propLoc,
            "required",
            "optional",
            "Clients assuming '" + propName + "' is always present must add null/undefined checks."
          );
        } else if (wasReq && !isReq && direction !== "response") {
          pushChange(
            "NON_BREAKING",
            "REQ_PROP_BECAME_OPTIONAL",
            "Request field relaxed from required to optional: " + propLoc,
            "required",
            "optional",
            "Backward-compatible relaxation."
          );
        }

        diffSchemaNodes({
          oldDoc: oldDoc,
          newDoc: newDoc,
          oldSchema: oldProps[propName],
          newSchema: newProps[propName],
          direction: direction,
          location: propLoc,
          changes: changes,
          method: method,
          path: path,
          category: category,
          depth: depth + 1
        });
      }
    }

    // Also catch required keys added/removed even when properties map omits them
    var orphanAddedReq = newReq.filter(function (r) {
      return oldReq.indexOf(r) === -1 && !Object.prototype.hasOwnProperty.call(newProps, r) && !Object.prototype.hasOwnProperty.call(oldProps, r);
    });
    for (var o = 0; o < orphanAddedReq.length; o++) {
      if (direction !== "response") {
        pushChange(
          "BREAKING",
          direction === "contract" ? "SCHEMA_REQUIRED_PROP_ADDED" : "REQ_REQUIRED_PROP_ADDED",
          "Required key added at " + loc + "." + orphanAddedReq[o],
          "optional/absent",
          "required",
          "Provide a default value or keep optional."
        );
      }
    }

    // 7. Array items traversal
    if (isPlainObject(oldSchema.items) && isPlainObject(newSchema.items)) {
      diffSchemaNodes({
        oldDoc: oldDoc,
        newDoc: newDoc,
        oldSchema: oldSchema.items,
        newSchema: newSchema.items,
        direction: direction,
        location: loc + "[]",
        changes: changes,
        method: method,
        path: path,
        category: category,
        depth: depth + 1
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 4. OpenAPI 3.x & Swagger 2.0 Breaking-Change Engine
  // ---------------------------------------------------------------------------
  function collectOperationParams(doc, pathObj, opObj) {
    var map = {};
    var sources = [];
    if (Array.isArray(pathObj.parameters)) {
      sources = sources.concat(pathObj.parameters);
    }
    if (Array.isArray(opObj.parameters)) {
      sources = sources.concat(opObj.parameters);
    }
    for (var i = 0; i < sources.length; i++) {
      var p = resolveObjectNode(doc, sources[i], {}, 0);
      if (!isPlainObject(p) || !p.name || p.in === "body") {
        continue;
      }
      var pIn = p.in || "query";
      var key = pIn + ":" + p.name;
      map[key] = {
        name: p.name,
        in: pIn,
        required: Boolean(p.required) || pIn === "path",
        schema: isPlainObject(p.schema) ? p.schema : { type: p.type || "string", enum: p.enum, minimum: p.minimum, maximum: p.maximum, minLength: p.minLength, maxLength: p.maxLength }
      };
    }
    return map;
  }

  function extractRequestBodies(doc, opObj) {
    // OpenAPI 3.x
    if (isPlainObject(opObj.requestBody)) {
      var rb = resolveObjectNode(doc, opObj.requestBody, {}, 0);
      var content = isPlainObject(rb.content) ? rb.content : {};
      var mediaMap = {};
      var mKeys = Object.keys(content);
      for (var i = 0; i < mKeys.length; i++) {
        mediaMap[mKeys[i]] = isPlainObject(content[mKeys[i]].schema) ? content[mKeys[i]].schema : {};
      }
      return { required: Boolean(rb.required), media: mediaMap };
    }
    // Swagger 2.0 body parameter
    if (Array.isArray(opObj.parameters)) {
      for (var j = 0; j < opObj.parameters.length; j++) {
        var param = resolveObjectNode(doc, opObj.parameters[j], {}, 0);
        if (isPlainObject(param) && param.in === "body") {
          var consumes = Array.isArray(opObj.consumes) && opObj.consumes.length > 0
            ? opObj.consumes
            : (Array.isArray(doc.consumes) && doc.consumes.length > 0 ? doc.consumes : ["application/json"]);
          var swMedia = {};
          for (var c = 0; c < consumes.length; c++) {
            swMedia[consumes[c]] = isPlainObject(param.schema) ? param.schema : {};
          }
          return { required: Boolean(param.required), media: swMedia };
        }
      }
    }
    return { required: false, media: {} };
  }

  function extractResponses(doc, opObj) {
    var out = {};
    var rawRes = isPlainObject(opObj.responses) ? opObj.responses : {};
    var codes = Object.keys(rawRes);
    for (var i = 0; i < codes.length; i++) {
      var code = codes[i];
      var resObj = resolveObjectNode(doc, rawRes[code], {}, 0);
      if (!isPlainObject(resObj)) {
        continue;
      }
      var mediaMap = {};
      if (isPlainObject(resObj.content)) {
        var mTypes = Object.keys(resObj.content);
        for (var j = 0; j < mTypes.length; j++) {
          mediaMap[mTypes[j]] = isPlainObject(resObj.content[mTypes[j]].schema) ? resObj.content[mTypes[j]].schema : {};
        }
      } else if (isPlainObject(resObj.schema)) {
        // Swagger 2.0 response schema
        var produces = Array.isArray(opObj.produces) && opObj.produces.length > 0
          ? opObj.produces
          : (Array.isArray(doc.produces) && doc.produces.length > 0 ? doc.produces : ["application/json"]);
        for (var p = 0; p < produces.length; p++) {
          mediaMap[produces[p]] = resObj.schema;
        }
      }
      out[code] = { media: mediaMap };
    }
    return out;
  }

  function summarizeChanges(changes) {
    var breaking = 0;
    var warning = 0;
    var nonBreaking = 0;
    for (var i = 0; i < changes.length; i++) {
      if (changes[i].severity === "BREAKING") {
        breaking += 1;
      } else if (changes[i].severity === "WARNING") {
        warning += 1;
      } else {
        nonBreaking += 1;
      }
    }
    var verdict = "NO_CHANGES";
    var semver = "NONE";
    if (breaking > 0) {
      verdict = "BREAKING_CHANGES_DETECTED";
      semver = "MAJOR";
    } else if (nonBreaking > 0) {
      verdict = warning > 0 ? "BACKWARD_COMPATIBLE_WITH_WARNINGS" : "NON_BREAKING";
      semver = "MINOR";
    } else if (warning > 0) {
      verdict = "BACKWARD_COMPATIBLE_WITH_WARNINGS";
      semver = "PATCH";
    }
    return {
      breaking: breaking,
      warning: warning,
      nonBreaking: nonBreaking,
      total: changes.length,
      verdict: verdict,
      semverRecommendation: semver
    };
  }

  function diffOpenApiSpecs(oldInput, newInput) {
    var pOld = parseSpecText(oldInput);
    if (!pOld.ok) {
      return { ok: false, error: "Left (Old) Spec Error: " + pOld.error };
    }
    var pNew = parseSpecText(newInput);
    if (!pNew.ok) {
      return { ok: false, error: "Right (New) Spec Error: " + pNew.error };
    }
    var oldDoc = pOld.value;
    var newDoc = pNew.value;
    if (!isPlainObject(oldDoc) || !isPlainObject(newDoc)) {
      return { ok: false, error: "Both OpenAPI/Swagger documents must be JSON/YAML objects." };
    }
    if (!isPlainObject(oldDoc.paths) || !isPlainObject(newDoc.paths)) {
      return { ok: false, error: "OpenAPI diff requires a top-level 'paths' object in both specifications. Switch to JSON Schema or Webhook Payload mode for non-OpenAPI JSON." };
    }

    var changes = [];
    function addChange(severity, rule, category, method, path, location, summary, oldVal, newVal, remediation) {
      changes.push({
        id: "CHG-" + String(changes.length + 1).padStart(3, "0"),
        severity: severity,
        rule: rule,
        category: category,
        method: method,
        path: path,
        location: location,
        summary: summary,
        oldValue: oldVal == null ? "-" : String(oldVal),
        newValue: newVal == null ? "-" : String(newVal),
        remediation: remediation || ""
      });
    }

    var allPaths = sortedUnique(Object.keys(oldDoc.paths).concat(Object.keys(newDoc.paths)));
    for (var pi = 0; pi < allPaths.length; pi++) {
      var apiPath = allPaths[pi];
      var oldPathObj = isPlainObject(oldDoc.paths[apiPath]) ? oldDoc.paths[apiPath] : null;
      var newPathObj = isPlainObject(newDoc.paths[apiPath]) ? newDoc.paths[apiPath] : null;

      if (oldPathObj && !newPathObj) {
        var oldMethodsForRemoved = HTTP_METHODS.filter(function (m) { return isPlainObject(oldPathObj[m]); });
        if (oldMethodsForRemoved.length === 0) {
          addChange("BREAKING", "ENDPOINT_REMOVED", "Endpoint", "ALL", apiPath, apiPath, "Endpoint path removed: " + apiPath, apiPath, "removed", "Restore path or publish migration path under /v2/.");
        } else {
          for (var rm = 0; rm < oldMethodsForRemoved.length; rm++) {
            var rMethod = oldMethodsForRemoved[rm].toUpperCase();
            addChange("BREAKING", "ENDPOINT_REMOVED", "Endpoint", rMethod, apiPath, rMethod + " " + apiPath, "Endpoint removed: " + rMethod + " " + apiPath, rMethod + " " + apiPath, "removed", "Keep endpoint deprecated before removal or bump major version.");
          }
        }
        continue;
      }

      if (!oldPathObj && newPathObj) {
        var addedMethods = HTTP_METHODS.filter(function (m) { return isPlainObject(newPathObj[m]); });
        if (addedMethods.length === 0) {
          addChange("NON_BREAKING", "ENDPOINT_ADDED", "Endpoint", "ALL", apiPath, apiPath, "New endpoint path added: " + apiPath, "absent", apiPath, "Safe additive endpoint.");
        } else {
          for (var am = 0; am < addedMethods.length; am++) {
            var aMethod = addedMethods[am].toUpperCase();
            addChange("NON_BREAKING", "ENDPOINT_ADDED", "Endpoint", aMethod, apiPath, aMethod + " " + apiPath, "New endpoint added: " + aMethod + " " + apiPath, "absent", aMethod + " " + apiPath, "Safe additive operation.");
          }
        }
        continue;
      }

      for (var mi = 0; mi < HTTP_METHODS.length; mi++) {
        var m = HTTP_METHODS[mi];
        var M = m.toUpperCase();
        var oldOp = isPlainObject(oldPathObj[m]) ? oldPathObj[m] : null;
        var newOp = isPlainObject(newPathObj[m]) ? newPathObj[m] : null;

        if (oldOp && !newOp) {
          addChange("BREAKING", "ENDPOINT_REMOVED", "Endpoint", M, apiPath, M + " " + apiPath, "Operation removed: " + M + " " + apiPath, M + " " + apiPath, "removed", "Deprecate first with Sunset header before removing operation.");
          continue;
        }
        if (!oldOp && newOp) {
          addChange("NON_BREAKING", "ENDPOINT_ADDED", "Endpoint", M, apiPath, M + " " + apiPath, "Operation added: " + M + " " + apiPath, "absent", M + " " + apiPath, "Backward-compatible new operation.");
          continue;
        }
        if (!oldOp && !newOp) {
          continue;
        }

        if (!oldOp.deprecated && newOp.deprecated) {
          addChange("WARNING", "OPERATION_DEPRECATED", "Lifecycle", M, apiPath, M + " " + apiPath, "Operation marked deprecated: " + M + " " + apiPath, "deprecated: false", "deprecated: true", "Announce sunset timeline in release notes.");
        }

        // Parameters diff
        var oldParams = collectOperationParams(oldDoc, oldPathObj, oldOp);
        var newParams = collectOperationParams(newDoc, newPathObj, newOp);
        var pKeys = sortedUnique(Object.keys(oldParams).concat(Object.keys(newParams)));
        for (var pk = 0; pk < pKeys.length; pk++) {
          var pKey = pKeys[pk];
          var opP = oldParams[pKey];
          var npP = newParams[pKey];
          if (opP && !npP) {
            addChange("BREAKING", "PARAM_REMOVED", "Parameter", M, apiPath, pKey, "Parameter removed: " + pKey, opP.name, "removed", "Existing callers passing '" + opP.name + "' may break or lose filtering.");
          } else if (!opP && npP) {
            if (npP.required) {
              addChange("BREAKING", "PARAM_REQUIRED_ADDED", "Parameter", M, apiPath, pKey, "New required parameter added: " + pKey, "absent", "required", "Make parameter optional with a default or bump major version.");
            } else {
              addChange("NON_BREAKING", "PARAM_OPTIONAL_ADDED", "Parameter", M, apiPath, pKey, "New optional parameter added: " + pKey, "absent", "optional", "Safe additive parameter.");
            }
          } else if (opP && npP) {
            if (!opP.required && npP.required) {
              addChange("BREAKING", "PARAM_BECAME_REQUIRED", "Parameter", M, apiPath, pKey, "Parameter became required: " + pKey, "optional", "required", "Requests omitting '" + npP.name + "' will fail with 400/422.");
            } else if (opP.required && !npP.required) {
              addChange("NON_BREAKING", "PARAM_BECAME_OPTIONAL", "Parameter", M, apiPath, pKey, "Parameter relaxed to optional: " + pKey, "required", "optional", "Backward-compatible relaxation.");
            }
            diffSchemaNodes({
              oldDoc: oldDoc,
              newDoc: newDoc,
              oldSchema: opP.schema,
              newSchema: npP.schema,
              direction: "request",
              location: "param." + pKey,
              changes: changes,
              method: M,
              path: apiPath,
              category: "Parameter"
            });
          }
        }

        // Request body diff
        var oldBody = extractRequestBodies(oldDoc, oldOp);
        var newBody = extractRequestBodies(newDoc, newOp);
        if (!oldBody.required && newBody.required) {
          addChange("BREAKING", "REQUEST_BODY_REQUIRED", "Request Body", M, apiPath, "requestBody", "Request body changed from optional to required on " + M + " " + apiPath, "optional", "required", "Callers sending empty body will now fail validation.");
        }
        var oldMediaKeys = Object.keys(oldBody.media);
        var newMediaKeys = Object.keys(newBody.media);
        var allReqMedia = sortedUnique(oldMediaKeys.concat(newMediaKeys));
        for (var rmIdx = 0; rmIdx < allReqMedia.length; rmIdx++) {
          var media = allReqMedia[rmIdx];
          if (oldBody.media[media] && !newBody.media[media]) {
            addChange("BREAKING", "REQUEST_MEDIA_REMOVED", "Request Body", M, apiPath, "requestBody[" + media + "]", "Request media type removed: " + media, media, "removed", "Continue accepting '" + media + "' until clients migrate.");
          } else if (!oldBody.media[media] && newBody.media[media]) {
            addChange("NON_BREAKING", "REQUEST_MEDIA_ADDED", "Request Body", M, apiPath, "requestBody[" + media + "]", "Request media type added: " + media, "absent", media, "Safe additive content-type support.");
          } else {
            diffSchemaNodes({
              oldDoc: oldDoc,
              newDoc: newDoc,
              oldSchema: oldBody.media[media],
              newSchema: newBody.media[media],
              direction: "request",
              location: "requestBody[" + media + "]",
              changes: changes,
              method: M,
              path: apiPath,
              category: "Request Body"
            });
          }
        }

        // Responses diff
        var oldRes = extractResponses(oldDoc, oldOp);
        var newRes = extractResponses(newDoc, newOp);
        var allCodes = sortedUnique(Object.keys(oldRes).concat(Object.keys(newRes)));
        for (var rc = 0; rc < allCodes.length; rc++) {
          var statusCode = allCodes[rc];
          var isSuccess = /^2\d\d$/.test(statusCode) || statusCode === "default";
          if (oldRes[statusCode] && !newRes[statusCode]) {
            addChange(
              isSuccess ? "BREAKING" : "WARNING",
              "RESPONSE_STATUS_REMOVED",
              "Response",
              M,
              apiPath,
              "responses." + statusCode,
              "Response status code removed: " + statusCode,
              statusCode,
              "removed",
              "Consumers branching on HTTP " + statusCode + " may break."
            );
            continue;
          }
          if (!oldRes[statusCode] && newRes[statusCode]) {
            addChange("NON_BREAKING", "RESPONSE_STATUS_ADDED", "Response", M, apiPath, "responses." + statusCode, "Response status code added: " + statusCode, "absent", statusCode, "Document new status code for integrators.");
            continue;
          }

          var allResMedia = sortedUnique(Object.keys(oldRes[statusCode].media).concat(Object.keys(newRes[statusCode].media)));
          for (var rmi = 0; rmi < allResMedia.length; rmi++) {
            var rMedia = allResMedia[rmi];
            if (oldRes[statusCode].media[rMedia] && !newRes[statusCode].media[rMedia]) {
              addChange(
                isSuccess ? "BREAKING" : "WARNING",
                "RESPONSE_MEDIA_REMOVED",
                "Response",
                M,
                apiPath,
                "responses." + statusCode + "[" + rMedia + "]",
                "Response media type removed: " + rMedia + " (" + statusCode + ")",
                rMedia,
                "removed",
                "Preserve '" + rMedia + "' content-type serialization."
              );
            } else if (oldRes[statusCode].media[rMedia] && newRes[statusCode].media[rMedia]) {
              diffSchemaNodes({
                oldDoc: oldDoc,
                newDoc: newDoc,
                oldSchema: oldRes[statusCode].media[rMedia],
                newSchema: newRes[statusCode].media[rMedia],
                direction: "response",
                location: "responses." + statusCode + "[" + rMedia + "]",
                changes: changes,
                method: M,
                path: apiPath,
                category: "Response"
              });
            }
          }
        }
      }
    }

    var stats = summarizeChanges(changes);
    var oldMeta = {
      kind: detectDocumentKind(oldDoc),
      title: (oldDoc.info && oldDoc.info.title) || "Old API Spec",
      version: (oldDoc.info && oldDoc.info.version) || "v1"
    };
    var newMeta = {
      kind: detectDocumentKind(newDoc),
      title: (newDoc.info && newDoc.info.title) || "New API Spec",
      version: (newDoc.info && newDoc.info.version) || "v2"
    };

    var result = {
      ok: true,
      mode: "openapi",
      oldFormat: pOld.format,
      newFormat: pNew.format,
      oldMeta: oldMeta,
      newMeta: newMeta,
      verdict: stats.verdict,
      semverRecommendation: stats.semverRecommendation,
      summary: {
        breaking: stats.breaking,
        warning: stats.warning,
        nonBreaking: stats.nonBreaking,
        total: stats.total
      },
      changes: changes
    };
    result.markdown = formatMarkdownChangelog(result);
    return result;
  }

  // ---------------------------------------------------------------------------
  // 5. Standalone JSON Schema Diff Engine
  // ---------------------------------------------------------------------------
  function diffJsonSchemas(oldInput, newInput) {
    var pOld = parseSpecText(oldInput);
    if (!pOld.ok) {
      return { ok: false, error: "Left (Old) JSON Schema Error: " + pOld.error };
    }
    var pNew = parseSpecText(newInput);
    if (!pNew.ok) {
      return { ok: false, error: "Right (New) JSON Schema Error: " + pNew.error };
    }
    if (!isPlainObject(pOld.value) || !isPlainObject(pNew.value)) {
      return { ok: false, error: "Both JSON Schema documents must be JSON/YAML objects." };
    }

    var changes = [];
    diffSchemaNodes({
      oldDoc: pOld.value,
      newDoc: pNew.value,
      oldSchema: pOld.value,
      newSchema: pNew.value,
      direction: "contract",
      location: "$",
      changes: changes,
      method: "SCHEMA",
      path: pNew.value.title || pOld.value.title || "$",
      category: "JSON Schema"
    });

    var stats = summarizeChanges(changes);
    var result = {
      ok: true,
      mode: "json_schema",
      oldFormat: pOld.format,
      newFormat: pNew.format,
      oldMeta: {
        kind: "json_schema",
        title: pOld.value.title || "Old JSON Schema",
        version: pOld.value.$id || pOld.value.version || "v1"
      },
      newMeta: {
        kind: "json_schema",
        title: pNew.value.title || "New JSON Schema",
        version: pNew.value.$id || pNew.value.version || "v2"
      },
      verdict: stats.verdict,
      semverRecommendation: stats.semverRecommendation,
      summary: {
        breaking: stats.breaking,
        warning: stats.warning,
        nonBreaking: stats.nonBreaking,
        total: stats.total
      },
      changes: changes
    };
    result.markdown = formatMarkdownChangelog(result);
    return result;
  }

  // ---------------------------------------------------------------------------
  // 6. JSON & Webhook Payload Diff Engine
  // ---------------------------------------------------------------------------
  function valueTypeOf(v) {
    if (v === null) {
      return "null";
    }
    if (Array.isArray(v)) {
      return "array";
    }
    return typeof v;
  }

  function diffPayloads(oldInput, newInput, options) {
    var pOld = parseSpecText(oldInput);
    if (!pOld.ok) {
      return { ok: false, error: "Left (Old) Payload Error: " + pOld.error };
    }
    var pNew = parseSpecText(newInput);
    if (!pNew.ok) {
      return { ok: false, error: "Right (New) Payload Error: " + pNew.error };
    }

    var opts = isPlainObject(options) ? options : {};
    var ignoreVolatile = opts.ignoreVolatile !== false;
    var volatileList = Array.isArray(opts.volatileKeys)
      ? opts.volatileKeys
      : (typeof opts.volatileKeys === "string"
          ? opts.volatileKeys.split(",").map(function (s) { return s.trim(); }).filter(Boolean)
          : DEFAULT_VOLATILE_KEYS);
    var volatileMap = {};
    if (ignoreVolatile) {
      for (var v = 0; v < volatileList.length; v++) {
        volatileMap[volatileList[v]] = true;
      }
    }

    var changes = [];
    var ignoredCount = 0;

    function pushPayloadChange(severity, rule, path, summary, oldVal, newVal, remediation) {
      changes.push({
        id: "CHG-" + String(changes.length + 1).padStart(3, "0"),
        severity: severity,
        rule: rule,
        category: "Payload",
        method: "JSON",
        path: path,
        location: path,
        summary: summary,
        oldValue: oldVal == null ? "-" : String(oldVal),
        newValue: newVal == null ? "-" : String(newVal),
        remediation: remediation || ""
      });
    }

    function formatScalarPreview(val) {
      var s = typeof val === "string" ? '"' + val + '"' : JSON.stringify(val);
      return s && s.length > 90 ? s.slice(0, 87) + "..." : s;
    }

    function walk(a, b, jsonPath, depth) {
      if (depth > 20) {
        return;
      }
      var ta = valueTypeOf(a);
      var tb = valueTypeOf(b);
      if (ta !== tb) {
        pushPayloadChange(
          "BREAKING",
          "PAYLOAD_TYPE_CHANGED",
          jsonPath,
          "Payload type changed at " + jsonPath + " (" + ta + " -> " + tb + ")",
          ta + " (" + formatScalarPreview(a) + ")",
          tb + " (" + formatScalarPreview(b) + ")",
          "Webhook consumers deserializing " + jsonPath + " as " + ta + " will fail."
        );
        return;
      }

      if (ta === "array") {
        if (a.length !== b.length) {
          pushPayloadChange(
            "WARNING",
            "PAYLOAD_ARRAY_LENGTH_CHANGED",
            jsonPath,
            "Array length changed at " + jsonPath + " (" + a.length + " -> " + b.length + ")",
            a.length + " items",
            b.length + " items",
            "Verify array pagination or batch invariants."
          );
        }
        var minLen = Math.min(a.length, b.length);
        for (var i = 0; i < minLen; i++) {
          walk(a[i], b[i], jsonPath + "[" + i + "]", depth + 1);
        }
        return;
      }

      if (ta === "object") {
        var keys = sortedUnique(Object.keys(a).concat(Object.keys(b)));
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k];
          if (volatileMap[key]) {
            ignoredCount += 1;
            continue;
          }
          var childPath = jsonPath + "." + key;
          var inA = Object.prototype.hasOwnProperty.call(a, key);
          var inB = Object.prototype.hasOwnProperty.call(b, key);
          if (inA && !inB) {
            pushPayloadChange(
              "BREAKING",
              "PAYLOAD_KEY_REMOVED",
              childPath,
              "Payload field removed: " + childPath,
              formatScalarPreview(a[key]),
              "removed",
              "Update webhook consumers before dropping field '" + key + "'."
            );
          } else if (!inA && inB) {
            pushPayloadChange(
              "NON_BREAKING",
              "PAYLOAD_KEY_ADDED",
              childPath,
              "New payload field added: " + childPath,
              "absent",
              formatScalarPreview(b[key]),
              "Safe additive field for tolerant JSON parsers."
            );
          } else {
            walk(a[key], b[key], childPath, depth + 1);
          }
        }
        return;
      }

      if (a !== b) {
        pushPayloadChange(
          "WARNING",
          "PAYLOAD_VALUE_CHANGED",
          jsonPath,
          "Value changed at " + jsonPath,
          formatScalarPreview(a),
          formatScalarPreview(b),
          "Confirm value shift is expected for this event/fixture."
        );
      }
    }

    walk(pOld.value, pNew.value, "$", 0);

    var stats = summarizeChanges(changes);
    var result = {
      ok: true,
      mode: "webhook",
      oldFormat: pOld.format,
      newFormat: pNew.format,
      ignoredVolatileKeysCount: ignoredCount,
      oldMeta: {
        kind: "json_payload",
        title: (isPlainObject(pOld.value) && (pOld.value.event || pOld.value.type)) || "Old Payload",
        version: "old"
      },
      newMeta: {
        kind: "json_payload",
        title: (isPlainObject(pNew.value) && (pNew.value.event || pNew.value.type)) || "New Payload",
        version: "new"
      },
      verdict: stats.verdict,
      semverRecommendation: stats.semverRecommendation,
      summary: {
        breaking: stats.breaking,
        warning: stats.warning,
        nonBreaking: stats.nonBreaking,
        total: stats.total
      },
      changes: changes
    };
    result.markdown = formatMarkdownChangelog(result);
    return result;
  }

  // ---------------------------------------------------------------------------
  // 7. Markdown Changelog Formatter
  // ---------------------------------------------------------------------------
  function formatMarkdownChangelog(diffResult) {
    if (!diffResult || !diffResult.ok) {
      return "# Breaking-Change Report\n\nNo valid diff available.\n";
    }
    var lines = [];
    var title = diffResult.newMeta && diffResult.newMeta.title ? diffResult.newMeta.title : "API Contract";
    var oldVer = diffResult.oldMeta && diffResult.oldMeta.version ? diffResult.oldMeta.version : "old";
    var newVer = diffResult.newMeta && diffResult.newMeta.version ? diffResult.newMeta.version : "new";

    lines.push("# Breaking-Change Changelog: " + title + " (" + oldVer + " -> " + newVer + ")");
    lines.push("");
    lines.push("- **Mode**: `" + diffResult.mode + "`");
    lines.push("- **Verdict**: `" + diffResult.verdict + "`");
    lines.push("- **Recommended SemVer Bump**: `" + diffResult.semverRecommendation + "`");
    lines.push("- **Summary**: " + diffResult.summary.breaking + " Breaking | " + diffResult.summary.warning + " Warnings | " + diffResult.summary.nonBreaking + " Non-Breaking");
    if (typeof diffResult.ignoredVolatileKeysCount === "number" && diffResult.ignoredVolatileKeysCount > 0) {
      lines.push("- **Volatile Keys Ignored**: " + diffResult.ignoredVolatileKeysCount);
    }
    lines.push("");

    function appendGroup(heading, severity) {
      var subset = diffResult.changes.filter(function (c) { return c.severity === severity; });
      if (subset.length === 0) {
        return;
      }
      lines.push("## " + heading + " (" + subset.length + ")");
      lines.push("");
      for (var i = 0; i < subset.length; i++) {
        var c = subset[i];
        lines.push("- **[" + c.rule + "]** `" + c.method + " " + c.path + "` (`" + c.location + "`): " + c.summary);
        lines.push("  - Old: `" + c.oldValue + "` -> New: `" + c.newValue + "`");
        if (c.remediation) {
          lines.push("  - Action: " + c.remediation);
        }
      }
      lines.push("");
    }

    if (diffResult.changes.length === 0) {
      lines.push("## Result");
      lines.push("");
      lines.push("No structural or contract differences detected.");
      lines.push("");
    } else {
      appendGroup("Breaking Changes", "BREAKING");
      appendGroup("Warnings & Deprecations", "WARNING");
      appendGroup("Non-Breaking Additions", "NON_BREAKING");
    }

    lines.push("---");
    lines.push("_Generated 100% locally in-browser with DevPulse OpenAPI Diff Studio (`connect-src 'none'`)._");
    return lines.join("\n") + "\n";
  }

  // ---------------------------------------------------------------------------
  // 8. Unified Auto-Detect Runner & Built-in Samples
  // ---------------------------------------------------------------------------
  function runDiff(oldInput, newInput, options) {
    var opts = isPlainObject(options) ? options : {};
    var requestedMode = opts.mode || "auto";
    if (requestedMode === "openapi") {
      return diffOpenApiSpecs(oldInput, newInput);
    }
    if (requestedMode === "json_schema") {
      return diffJsonSchemas(oldInput, newInput);
    }
    if (requestedMode === "webhook") {
      return diffPayloads(oldInput, newInput, opts);
    }

    var pOld = parseSpecText(oldInput);
    if (!pOld.ok) {
      return { ok: false, error: "Left (Old) Input Error: " + pOld.error };
    }
    var pNew = parseSpecText(newInput);
    if (!pNew.ok) {
      return { ok: false, error: "Right (New) Input Error: " + pNew.error };
    }
    var kOld = detectDocumentKind(pOld.value);
    var kNew = detectDocumentKind(pNew.value);
    if ((kOld === "openapi_3" || kOld === "swagger_2") && (kNew === "openapi_3" || kNew === "swagger_2")) {
      return diffOpenApiSpecs(oldInput, newInput);
    }
    if (kOld === "json_schema" && kNew === "json_schema") {
      return diffJsonSchemas(oldInput, newInput);
    }
    return diffPayloads(oldInput, newInput, opts);
  }

  var SAMPLES = {
    openapi: {
      oldSpec: {
        openapi: "3.0.3",
        info: { title: "DevPulse Billing API", version: "1.4.0" },
        paths: {
          "/v1/charges": {
            post: {
              summary: "Create a charge",
              parameters: [
                { name: "idempotency_key", in: "header", required: false, schema: { type: "string" } }
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/ChargeRequest" }
                  }
                }
              },
              responses: {
                "200": {
                  description: "Charge succeeded",
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/ChargeResponse" }
                    }
                  }
                }
              }
            }
          },
          "/v1/invoices/{invoice_id}": {
            delete: {
              summary: "Delete draft invoice",
              parameters: [
                { name: "invoice_id", in: "path", required: true, schema: { type: "string" } }
              ],
              responses: {
                "204": { description: "Deleted" }
              }
            }
          }
        },
        components: {
          schemas: {
            ChargeRequest: {
              type: "object",
              required: ["amount_cents", "currency"],
              properties: {
                amount_cents: { type: "integer", minimum: 50 },
                currency: { type: "string", enum: ["USD", "EUR", "GBP", "JPY"] },
                customer_email: { type: "string" }
              }
            },
            ChargeResponse: {
              type: "object",
              required: ["charge_id", "status", "legacy_tax_id"],
              properties: {
                charge_id: { type: "string" },
                status: { type: "string", enum: ["succeeded", "pending"] },
                legacy_tax_id: { type: "string" }
              }
            }
          }
        }
      },
      newSpec: {
        openapi: "3.0.3",
        info: { title: "DevPulse Billing API", version: "2.0.0" },
        paths: {
          "/v1/charges": {
            post: {
              summary: "Create a charge",
              parameters: [
                { name: "idempotency_key", in: "header", required: true, schema: { type: "string" } },
                { name: "workspace_id", in: "query", required: true, schema: { type: "string" } }
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/ChargeRequest" }
                  }
                }
              },
              responses: {
                "200": {
                  description: "Charge succeeded",
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/ChargeResponse" }
                    }
                  }
                }
              }
            }
          },
          "/v2/payouts": {
            get: {
              summary: "List payouts",
              responses: {
                "200": {
                  description: "OK",
                  content: {
                    "application/json": {
                      schema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } } }
                    }
                  }
                }
              }
            }
          }
        },
        components: {
          schemas: {
            ChargeRequest: {
              type: "object",
              required: ["amount_cents", "currency", "merchant_account_id"],
              properties: {
                amount_cents: { type: "integer", minimum: 100 },
                currency: { type: "string", enum: ["USD", "EUR"] },
                customer_email: { type: "string" },
                merchant_account_id: { type: "string" }
              }
            },
            ChargeResponse: {
              type: "object",
              required: ["charge_id", "status"],
              properties: {
                charge_id: { type: "string" },
                status: { type: "string", enum: ["succeeded", "pending", "requires_action"] },
                settled_at: { type: "string" }
              }
            }
          }
        }
      }
    },
    swagger2: {
      oldSpec: {
        swagger: "2.0",
        info: { title: "Orders Legacy API", version: "1.0.0" },
        paths: {
          "/orders": {
            post: {
              parameters: [
                {
                  name: "body",
                  in: "body",
                  required: true,
                  schema: { $ref: "#/definitions/OrderInput" }
                }
              ],
              responses: {
                "201": {
                  description: "Created",
                  schema: { $ref: "#/definitions/OrderResult" }
                }
              }
            }
          }
        },
        definitions: {
          OrderInput: {
            type: "object",
            required: ["sku"],
            properties: {
              sku: { type: "string" },
              priority: { type: "string", enum: ["standard", "express", "overnight"] }
            }
          },
          OrderResult: {
            type: "object",
            properties: {
              order_id: { type: "string" },
              warehouse_code: { type: "string" }
            }
          }
        }
      },
      newSpec: {
        swagger: "2.0",
        info: { title: "Orders Legacy API", version: "1.2.0" },
        paths: {
          "/orders": {
            post: {
              parameters: [
                {
                  name: "body",
                  in: "body",
                  required: true,
                  schema: { $ref: "#/definitions/OrderInput" }
                }
              ],
              responses: {
                "201": {
                  description: "Created",
                  schema: { $ref: "#/definitions/OrderResult" }
                }
              }
            }
          }
        },
        definitions: {
          OrderInput: {
            type: "object",
            required: ["sku", "region"],
            properties: {
              sku: { type: "string" },
              region: { type: "string" },
              priority: { type: "string", enum: ["standard", "express"] }
            }
          },
          OrderResult: {
            type: "object",
            properties: {
              order_id: { type: "string" },
              tracking_url: { type: "string" }
            }
          }
        }
      }
    },
    jsonSchema: {
      oldSpec: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $id: "https://example.com/schemas/checkout-session.v1.json",
        title: "CheckoutSession",
        type: "object",
        required: ["session_id", "currency", "line_items"],
        additionalProperties: true,
        properties: {
          session_id: { type: "string", minLength: 8 },
          currency: { type: "string", enum: ["USD", "EUR", "CAD"] },
          coupon_code: { type: "string" },
          legacy_promo_tag: { type: "string" },
          line_items: {
            type: "array",
            items: { $ref: "#/$defs/LineItem" }
          }
        },
        $defs: {
          LineItem: {
            type: "object",
            required: ["sku", "qty"],
            properties: {
              sku: { type: "string" },
              qty: { type: "integer", minimum: 1 }
            }
          }
        }
      },
      newSpec: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $id: "https://example.com/schemas/checkout-session.v2.json",
        title: "CheckoutSession",
        type: "object",
        required: ["session_id", "currency", "coupon_code", "line_items", "tax_jurisdiction"],
        additionalProperties: false,
        properties: {
          session_id: { type: "string", minLength: 12 },
          currency: { type: "string", enum: ["USD", "EUR"] },
          coupon_code: { type: "string" },
          tax_jurisdiction: { type: "string" },
          metadata: { type: "object" },
          line_items: {
            type: "array",
            items: { $ref: "#/$defs/LineItem" }
          }
        },
        $defs: {
          LineItem: {
            type: "object",
            required: ["sku", "qty", "unit_price_cents"],
            properties: {
              sku: { type: "string" },
              qty: { type: "integer", minimum: 1 },
              unit_price_cents: { type: "integer", minimum: 0 }
            }
          }
        }
      }
    },
    webhook: {
      oldSpec: {
        event: "invoice.payment_succeeded",
        api_version: "2025-11-01",
        request_id: "req_01JABC9981",
        timestamp: "2026-12-01T10:00:00Z",
        data: {
          invoice_id: "in_9042",
          amount_paid: 4900,
          currency: "usd",
          customer: {
            id: "cus_771",
            plan_tier: "pro",
            legacy_billing_ref: "OLD-REF-99"
          }
        }
      },
      newSpec: {
        event: "invoice.payment_succeeded",
        api_version: "2026-12-01",
        request_id: "req_01JXYZ4410",
        timestamp: "2026-12-09T06:15:00Z",
        data: {
          invoice_id: "in_9042",
          amount_paid: "49.00",
          currency: "usd",
          customer: {
            id: "cus_771",
            plan_tier: "team",
            tax_exempt_status: "none"
          }
        }
      }
    }
  };

  var api = {
    DEFAULT_VOLATILE_KEYS: DEFAULT_VOLATILE_KEYS,
    parseSpecText: parseSpecText,
    detectDocumentKind: detectDocumentKind,
    normalizeSchema: normalizeSchema,
    diffOpenApiSpecs: diffOpenApiSpecs,
    diffJsonSchemas: diffJsonSchemas,
    diffPayloads: diffPayloads,
    formatMarkdownChangelog: formatMarkdownChangelog,
    runDiff: runDiff,
    samples: SAMPLES
  };

  root.OpenApiDiffStudioEngine = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
