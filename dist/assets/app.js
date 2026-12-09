/*
 * DevPulse OpenAPI Diff Studio — Zero-Upload Browser Controller
 * Strict CSP compatible: no inline scripts, DOM textContent/createElement only, zero dynamic evaluation, connect-src 'none'.
 */
(function () {
  "use strict";

  var Engine = typeof globalThis !== "undefined" ? globalThis.OpenApiDiffStudioEngine : null;

  var state = {
    mode: "auto",
    severityFilter: "ALL",
    searchQuery: "",
    lastResult: null,
    debounceTimer: null
  };

  function byId(id) {
    return typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null;
  }

  function showToast(msg) {
    var toast = byId("toastMsg");
    if (!toast) {
      return;
    }
    toast.textContent = msg;
    toast.classList.remove("hidden");
    if (typeof setTimeout === "function") {
      setTimeout(function () {
        toast.classList.add("hidden");
      }, 2600);
    }
  }

  function applyTheme(theme) {
    if (typeof document === "undefined" || !document.documentElement) {
      return;
    }
    var next = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    var btn = byId("themeToggleBtn");
    if (btn) {
      btn.textContent = next === "dark" ? "Light Theme" : "Dark Theme";
    }
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("devpulse_openapi_diff_theme", next);
      }
    } catch (_e) {
      // Ignore storage errors in restricted environments
    }
  }

  function initTheme() {
    var saved = "light";
    try {
      if (typeof localStorage !== "undefined") {
        var raw = localStorage.getItem("devpulse_openapi_diff_theme");
        if (raw === "dark" || raw === "light") {
          saved = raw;
        }
      }
    } catch (_e) {
      saved = "light";
    }
    applyTheme(saved);
    var btn = byId("themeToggleBtn");
    if (btn) {
      btn.addEventListener("click", function () {
        var cur = document.documentElement.getAttribute("data-theme") || "light";
        applyTheme(cur === "dark" ? "light" : "dark");
      });
    }
  }

  function copyText(text, label) {
    var content = String(text || "");
    if (!content) {
      showToast("Nothing to copy yet.");
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(content).then(
        function () { showToast((label || "Output") + " copied to clipboard."); },
        function () { fallbackCopy(content, label); }
      );
      return;
    }
    fallbackCopy(content, label);
  }

  function fallbackCopy(content, label) {
    if (typeof document === "undefined" || !document.body) {
      return;
    }
    var ta = document.createElement("textarea");
    ta.value = content;
    ta.className = "sr-only-copy";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast((label || "Output") + " copied to clipboard.");
    } catch (_e) {
      showToast("Copy failed — please copy manually.");
    }
    document.body.removeChild(ta);
  }

  function downloadFile(content, filename, mimeType) {
    if (typeof Blob === "undefined" || typeof URL === "undefined" || typeof document === "undefined") {
      return;
    }
    var blob = new Blob([content], { type: mimeType || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
    showToast("Downloaded " + filename);
  }

  function clearChildren(el) {
    while (el && el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function setActiveButton(groupMap, activeKey) {
    var keys = Object.keys(groupMap);
    for (var i = 0; i < keys.length; i++) {
      var btn = byId(groupMap[keys[i]]);
      if (btn) {
        if (keys[i] === activeKey) {
          btn.classList.add("active");
          btn.setAttribute("aria-pressed", "true");
        } else {
          btn.classList.remove("active");
          btn.setAttribute("aria-pressed", "false");
        }
      }
    }
  }

  function updateMode(nextMode) {
    state.mode = nextMode;
    setActiveButton(
      {
        auto: "modeAutoBtn",
        openapi: "modeOpenApiBtn",
        json_schema: "modeJsonSchemaBtn",
        webhook: "modeWebhookBtn"
      },
      nextMode
    );
    var volRow = byId("volatileKeysRow");
    if (volRow) {
      if (nextMode === "webhook" || nextMode === "auto") {
        volRow.classList.remove("hidden");
      } else {
        volRow.classList.add("hidden");
      }
    }
    executeDiff();
  }

  function loadSamplePreset(presetName) {
    if (!Engine || !Engine.samples) {
      return;
    }
    var leftEl = byId("leftSpecInput");
    var rightEl = byId("rightSpecInput");
    if (!leftEl || !rightEl) {
      return;
    }
    var sample = Engine.samples[presetName];
    if (!sample) {
      return;
    }
    leftEl.value = JSON.stringify(sample.oldSpec, null, 2);
    rightEl.value = JSON.stringify(sample.newSpec, null, 2);

    if (presetName === "openapi" || presetName === "swagger2") {
      state.mode = "openapi";
    } else if (presetName === "jsonSchema") {
      state.mode = "json_schema";
    } else if (presetName === "webhook") {
      state.mode = "webhook";
    }
    updateMode(state.mode);
    showToast("Loaded " + presetName + " sample specs locally.");
  }

  function renderResults(res) {
    var errAlert = byId("diffErrorAlert");
    var verdictBadge = byId("verdictBadge");
    var semverBadge = byId("semverBadge");
    var kpiBreaking = byId("kpiBreaking");
    var kpiWarning = byId("kpiWarning");
    var kpiNonBreaking = byId("kpiNonBreaking");
    var kpiTotal = byId("kpiTotal");
    var tableBody = byId("diffTableBody");
    var emptyState = byId("diffEmptyState");
    var mdPreview = byId("markdownPreview");

    if (!res || !res.ok) {
      if (errAlert) {
        errAlert.textContent = (res && res.error) ? res.error : "Unable to parse specifications.";
        errAlert.classList.remove("hidden");
      }
      if (verdictBadge) {
        verdictBadge.textContent = "PARSE ERROR";
        verdictBadge.className = "verdict-pill verdict-breaking";
      }
      if (semverBadge) {
        semverBadge.textContent = "SemVer: -";
      }
      if (kpiBreaking) { kpiBreaking.textContent = "0"; }
      if (kpiWarning) { kpiWarning.textContent = "0"; }
      if (kpiNonBreaking) { kpiNonBreaking.textContent = "0"; }
      if (kpiTotal) { kpiTotal.textContent = "0"; }
      clearChildren(tableBody);
      if (emptyState) {
        emptyState.textContent = "Fix the JSON/YAML syntax error above to run the local diff.";
        emptyState.classList.remove("hidden");
      }
      if (mdPreview) {
        mdPreview.value = "";
      }
      return;
    }

    if (errAlert) {
      errAlert.classList.add("hidden");
      errAlert.textContent = "";
    }

    if (verdictBadge) {
      verdictBadge.textContent = res.verdict.replace(/_/g, " ");
      if (res.summary.breaking > 0) {
        verdictBadge.className = "verdict-pill verdict-breaking";
      } else if (res.summary.warning > 0) {
        verdictBadge.className = "verdict-pill verdict-warning";
      } else {
        verdictBadge.className = "verdict-pill verdict-clean";
      }
    }

    if (semverBadge) {
      semverBadge.textContent = "SemVer Bump: " + res.semverRecommendation + " (" + res.mode + ")";
    }

    if (kpiBreaking) { kpiBreaking.textContent = String(res.summary.breaking); }
    if (kpiWarning) { kpiWarning.textContent = String(res.summary.warning); }
    if (kpiNonBreaking) { kpiNonBreaking.textContent = String(res.summary.nonBreaking); }
    if (kpiTotal) { kpiTotal.textContent = String(res.summary.total); }

    if (mdPreview) {
      mdPreview.value = res.markdown || "";
    }

    if (!tableBody) {
      return;
    }
    clearChildren(tableBody);

    var query = state.searchQuery.trim().toLowerCase();
    var filtered = res.changes.filter(function (c) {
      if (state.severityFilter !== "ALL" && c.severity !== state.severityFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      var hay = [c.rule, c.method, c.path, c.location, c.summary, c.oldValue, c.newValue, c.remediation].join(" ").toLowerCase();
      return hay.indexOf(query) !== -1;
    });

    if (filtered.length === 0) {
      if (emptyState) {
        emptyState.textContent = res.changes.length === 0
          ? "Zero differences detected between Old and New inputs."
          : "No changes match the active severity/search filter.";
        emptyState.classList.remove("hidden");
      }
      return;
    }
    if (emptyState) {
      emptyState.classList.add("hidden");
    }

    for (var i = 0; i < filtered.length; i++) {
      var item = filtered[i];
      var tr = document.createElement("tr");

      var tdSev = document.createElement("td");
      var badge = document.createElement("span");
      badge.className = "sev-badge sev-" + item.severity.toLowerCase();
      badge.textContent = item.severity;
      tdSev.appendChild(badge);
      tr.appendChild(tdSev);

      var tdRule = document.createElement("td");
      var codeRule = document.createElement("code");
      codeRule.textContent = item.rule;
      tdRule.appendChild(codeRule);
      var catSub = document.createElement("div");
      catSub.className = "muted-small";
      catSub.textContent = item.category;
      tdRule.appendChild(catSub);
      tr.appendChild(tdRule);

      var tdTarget = document.createElement("td");
      var targetTop = document.createElement("div");
      var targetStrong = document.createElement("strong");
      targetStrong.textContent = item.method + " " + item.path;
      targetTop.appendChild(targetStrong);
      tdTarget.appendChild(targetTop);
      var targetLoc = document.createElement("code");
      targetLoc.textContent = item.location;
      tdTarget.appendChild(targetLoc);
      tr.appendChild(tdTarget);

      var tdDetail = document.createElement("td");
      var sumDiv = document.createElement("div");
      sumDiv.textContent = item.summary;
      tdDetail.appendChild(sumDiv);

      var diffMeta = document.createElement("div");
      diffMeta.className = "diff-values";
      diffMeta.textContent = "Old: " + item.oldValue + "  ->  New: " + item.newValue;
      tdDetail.appendChild(diffMeta);

      if (item.remediation) {
        var remDiv = document.createElement("div");
        remDiv.className = "muted-small";
        remDiv.textContent = "Action: " + item.remediation;
        tdDetail.appendChild(remDiv);
      }
      tr.appendChild(tdDetail);

      tableBody.appendChild(tr);
    }
  }

  function executeDiff() {
    if (!Engine) {
      return;
    }
    var leftEl = byId("leftSpecInput");
    var rightEl = byId("rightSpecInput");
    if (!leftEl || !rightEl) {
      return;
    }
    var volInput = byId("volatileKeysInput");
    var ignoreCb = byId("ignoreVolatileCheckbox");
    var opts = {
      mode: state.mode,
      ignoreVolatile: ignoreCb ? ignoreCb.checked : true,
      volatileKeys: volInput ? volInput.value : Engine.DEFAULT_VOLATILE_KEYS.join(", ")
    };
    var res = Engine.runDiff(leftEl.value, rightEl.value, opts);
    state.lastResult = res;
    renderResults(res);
  }

  function scheduleDiff() {
    if (typeof setTimeout !== "function") {
      executeDiff();
      return;
    }
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
    }
    state.debounceTimer = setTimeout(executeDiff, 180);
  }

  function wireFileInput(inputId, textareaId) {
    var input = byId(inputId);
    var target = byId(textareaId);
    if (!input || !target || typeof FileReader === "undefined") {
      return;
    }
    input.addEventListener("change", function (ev) {
      var files = ev && ev.target && ev.target.files;
      if (!files || files.length === 0) {
        return;
      }
      var file = files[0];
      var reader = new FileReader();
      reader.onload = function () {
        target.value = String(reader.result || "");
        executeDiff();
        showToast("Loaded local file: " + file.name);
      };
      reader.readAsText(file);
    });
  }

  function initWorkbench() {
    var wb = byId("diffWorkbench");
    if (!wb || !Engine) {
      return;
    }
    var defaultMode = wb.getAttribute("data-default-mode") || "auto";
    state.mode = defaultMode;

    var leftEl = byId("leftSpecInput");
    var rightEl = byId("rightSpecInput");
    var volInput = byId("volatileKeysInput");
    if (volInput && !volInput.value) {
      volInput.value = Engine.DEFAULT_VOLATILE_KEYS.join(", ");
    }

    var modeMap = {
      auto: "modeAutoBtn",
      openapi: "modeOpenApiBtn",
      json_schema: "modeJsonSchemaBtn",
      webhook: "modeWebhookBtn"
    };
    Object.keys(modeMap).forEach(function (modeKey) {
      var btn = byId(modeMap[modeKey]);
      if (btn) {
        btn.addEventListener("click", function () {
          updateMode(modeKey);
        });
      }
    });

    var sampleMap = {
      sampleOpenApiBtn: "openapi",
      sampleSwagger2Btn: "swagger2",
      sampleJsonSchemaBtn: "jsonSchema",
      sampleWebhookBtn: "webhook"
    };
    Object.keys(sampleMap).forEach(function (btnId) {
      var btn = byId(btnId);
      if (btn) {
        btn.addEventListener("click", function () {
          loadSamplePreset(sampleMap[btnId]);
        });
      }
    });

    var swapBtn = byId("swapSpecsBtn");
    if (swapBtn && leftEl && rightEl) {
      swapBtn.addEventListener("click", function () {
        var tmp = leftEl.value;
        leftEl.value = rightEl.value;
        rightEl.value = tmp;
        executeDiff();
        showToast("Swapped Old and New inputs.");
      });
    }

    var formatBtn = byId("formatSpecsBtn");
    if (formatBtn && leftEl && rightEl) {
      formatBtn.addEventListener("click", function () {
        var pL = Engine.parseSpecText(leftEl.value);
        var pR = Engine.parseSpecText(rightEl.value);
        if (pL.ok) { leftEl.value = JSON.stringify(pL.value, null, 2); }
        if (pR.ok) { rightEl.value = JSON.stringify(pR.value, null, 2); }
        executeDiff();
        showToast(pL.ok && pR.ok ? "Pretty-printed both inputs as JSON." : "Formatted valid side(s).");
      });
    }

    var clearBtn = byId("clearSpecsBtn");
    if (clearBtn && leftEl && rightEl) {
      clearBtn.addEventListener("click", function () {
        leftEl.value = "";
        rightEl.value = "";
        executeDiff();
      });
    }

    var runBtn = byId("runDiffBtn");
    if (runBtn) {
      runBtn.addEventListener("click", executeDiff);
    }

    if (leftEl) { leftEl.addEventListener("input", scheduleDiff); }
    if (rightEl) { rightEl.addEventListener("input", scheduleDiff); }
    if (volInput) { volInput.addEventListener("input", scheduleDiff); }
    var ignoreCb = byId("ignoreVolatileCheckbox");
    if (ignoreCb) { ignoreCb.addEventListener("change", executeDiff); }

    wireFileInput("leftFileInput", "leftSpecInput");
    wireFileInput("rightFileInput", "rightSpecInput");

    var filterMap = {
      ALL: "filterAllBtn",
      BREAKING: "filterBreakingBtn",
      WARNING: "filterWarningBtn",
      NON_BREAKING: "filterNonBreakingBtn"
    };
    Object.keys(filterMap).forEach(function (sev) {
      var btn = byId(filterMap[sev]);
      if (btn) {
        btn.addEventListener("click", function () {
          state.severityFilter = sev;
          setActiveButton(filterMap, sev);
          if (state.lastResult) {
            renderResults(state.lastResult);
          }
        });
      }
    });

    var searchInput = byId("diffSearchInput");
    if (searchInput) {
      searchInput.addEventListener("input", function () {
        state.searchQuery = searchInput.value || "";
        if (state.lastResult) {
          renderResults(state.lastResult);
        }
      });
    }

    var copyMdBtn = byId("copyMarkdownBtn");
    if (copyMdBtn) {
      copyMdBtn.addEventListener("click", function () {
        var mdEl = byId("markdownPreview");
        copyText(mdEl ? mdEl.value : "", "Breaking-Change Markdown");
      });
    }

    var dlMdBtn = byId("downloadMarkdownBtn");
    if (dlMdBtn) {
      dlMdBtn.addEventListener("click", function () {
        var mdEl = byId("markdownPreview");
        var text = mdEl ? mdEl.value : "";
        if (!text) {
          showToast("Run a valid diff first.");
          return;
        }
        downloadFile(text, "BREAKING-CHANGES.md", "text/markdown;charset=utf-8");
      });
    }

    var dlJsonBtn = byId("downloadJsonBtn");
    if (dlJsonBtn) {
      dlJsonBtn.addEventListener("click", function () {
        if (!state.lastResult || !state.lastResult.ok) {
          showToast("Run a valid diff first.");
          return;
        }
        var payload = {
          tool: "DevPulse OpenAPI Diff Studio",
          mode: state.lastResult.mode,
          verdict: state.lastResult.verdict,
          semverRecommendation: state.lastResult.semverRecommendation,
          summary: state.lastResult.summary,
          changes: state.lastResult.changes
        };
        downloadFile(JSON.stringify(payload, null, 2) + "\n", "openapi-diff-report.json", "application/json;charset=utf-8");
      });
    }

    // Load initial preset matching page context
    if (defaultMode === "json_schema") {
      loadSamplePreset("jsonSchema");
    } else if (defaultMode === "webhook") {
      loadSamplePreset("webhook");
    } else {
      loadSamplePreset("openapi");
    }
  }

  function initSnippetButtons() {
    var mcpBtn = byId("copyMcpSnippetBtn");
    var mcpPre = byId("mcpSnippetCode");
    if (mcpBtn && mcpPre) {
      mcpBtn.addEventListener("click", function () {
        copyText(mcpPre.textContent, "MCP Config JSON");
      });
    }
    var ghaBtn = byId("copyGhActionBtn");
    var ghaPre = byId("ghActionCode");
    if (ghaBtn && ghaPre) {
      ghaBtn.addEventListener("click", function () {
        copyText(ghaPre.textContent, "GitHub Actions YAML");
      });
    }
  }

  function bootstrap() {
    initTheme();
    initWorkbench();
    initSnippetButtons();
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootstrap);
    } else {
      bootstrap();
    }
  }
})();
