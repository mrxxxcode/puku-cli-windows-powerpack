/**
 * Patch: `/mode` slash command + `/pp` command family.
 *
 * Injects a slash command into the puku-cli bundle that can read and write the
 * live permission mode via the app state, honouring the same safety gates the
 * bundled UI uses.
 *
 * Why a patch is needed: switching modes mid-session requires mutating
 * `toolPermissionContext.mode` in the running app. There is no settings-only
 * way to do that.
 *
 * Injection point: the bundle's main IIFE body, right after `;var Hu=I(()=>{`.
 * That is a valid statement position inside the IIFE, so we can define our
 * command there and it will close over the bundle's own helpers
 * (`I`, `an`, `Bn`, ...).
 */

const NAME = 'mode-command';
// The marker MUST appear in the injected code, because the patcher uses it to
// detect "already applied" without re-running the (destructive) legacy-block
// removal.
const MARKER = 'puku_powerpack_cmd_v1';

// The bundle's slash-command registry looks like:  xZt=an(()=>[vXr,U2o,JLo,...
// We prepend our command object to that array.
//
// Two variants are handled:
//   PRISTINE : xZt=an(()=>[vXr,U2o,JLo,...
//   LEGACY   : the bundle was previously patched by the older
//              `puku_mode_command_v1_cmd` patch, so the registry reads
//              xZt=an(()=>[vXr,puku_mode_command_v1_cmd,U2o,JLo,...
const REGISTRY_ANCHORS = [
  'xZt=an(()=>[vXr,U2o,JLo,',
  'xZt=an(()=>[vXr,puku_mode_command_v1_cmd,U2o,JLo,',
];

// The legacy patch's injected implementation block, which we remove so the
// new implementation replaces it rather than coexisting with it.
const LEGACY_IMPL_START = 'var puku_mode_command_v1_call = async (e, t) => {';
const LEGACY_IMPL_END = 'var puku_mode_command_v1_cmd = {';
const LEGACY_FLAG = 'puku_mode_command_v1';

// The main IIFE body opener. Everything we define goes immediately after it.
const IIFE_ANCHOR = ';var Hu=I(()=>{';

/**
 * The injected implementation.
 *
 * It is written in the bundle's own terse style (short names, no TS) so that
 * it survives minifier assumptions and does not depend on any helper that
 * might not exist. The only bundle symbols we rely on are:
 *
 *   I   — React hook factory (used to wrap our component-free command)
 *   an  — the `useMemo`-ish helper used to build the command registry array
 *   Bn  — settings writer (deep merge into a settings scope)
 *
 * If `Bn` is missing at runtime we degrade gracefully (mode still switches for
 * the session, it just is not persisted).
 */
const IMPL = `
var puku_powerpack_cmd_v1 = (function () {
  var MODES = ["default","plan","acceptEdits","dontAsk","bypassPermissions","auto"];
  var ALIAS = {
    auto:"auto", autopilot:"auto", plan:"plan", planning:"plan",
    default:"default", manual:"default", normal:"default",
    accept:"acceptEdits", acceptedits:"acceptEdits", edits:"acceptEdits",
    dontask:"dontAsk", "don'task":"dontAsk", "don't ask":"dontAsk",
    bypass:"bypassPermissions", bypasspermissions:"bypassPermissions",
    god:"bypassPermissions", godmode:"bypassPermissions"
  };
  var LABEL = {
    default:"Default — prompts for most actions",
    plan:"Plan Mode — analysis only, no edits",
    acceptEdits:"Accept edits — auto-accepts file edits, still asks for Bash",
    dontAsk:"Don't Ask — never prompts; unmatched calls are denied",
    bypassPermissions:"Bypass Permissions — no checks at all",
    auto:"Autopilot — fully autonomous"
  };

  function modeList() {
    var out = ["**Available permission modes**", ""];
    for (var i = 0; i < MODES.length; i++) {
      var m = MODES[i];
      out.push("- \`" + m + "\` — " + (LABEL[m] || m));
    }
    out.push("");
    out.push("Aliases: autopilot/auto, manual/default, accept/acceptEdits, dontask, god/bypass.");
    return out.join("\\n");
  }

  function readUserSettings() {
    try {
      if (typeof Bn !== "function") return null;
      if (typeof userSettings !== "undefined") return userSettings;
    } catch (e) { /* fall through */ }
    return null;
  }

  function isDisabled(name) {
    try {
      var s = readUserSettings();
      if (!s || !s.permissions) return false;
      return s.permissions[name] === "disable";
    } catch (e) { return false; }
  }

  function currentMode(ctx) {
    return (ctx && ctx.mode) || "default";
  }

  function buildHelp() {
    return [
      "**puku-powerpack**",
      "",
      "Subcommands:",
      "- \`/pp mode\` or \`/mode\` — show the current mode",
      "- \`/pp mode <mode>\` — switch mode (auto-validates safety gates)",
      "- \`/pp mode list\` — list every mode with descriptions",
      "- \`/pp mode reset\` — back to \`default\`",
      "- \`/pp doctor\` — diagnose the powerpack installation",
      "- \`/pp mouse <on|off|clicks-only>\` — mouse tracking control",
      "- \`/pp keybindings\` — keybinding customization status",
      "",
      "Use \`/pp mode list\` for the full list of modes."
    ].join("\\n");
  }

  // Prefer the toolkit-owned constant that the keybinding-flag patch sets.
  // Fall back to the upstream eP symbol, whose name is a minified
  // implementation detail and could be renamed by any upstream release —
  // relying on it alone would make the report silently say "disabled" even
  // though the feature is on.
  function keybindingEnabled() {
    try {
      if (typeof puku_powerpack_keybinding_enabled !== "undefined") {
        return !!puku_powerpack_keybinding_enabled;
      }
    } catch (e) {}
    try { return typeof eP === "function" && !!eP(); } catch (e) {}
    return false;
  }

  function doctorReport(ctx, api) {
    var lines = ["**puku-powerpack doctor**", ""];
    try {
      var st = api.getAppState();
      lines.push("- mode: \`" + currentMode(st.toolPermissionContext || {}) + "\`");
    } catch (e) {
      lines.push("- mode: (could not read app state)");
    }
    lines.push("- mouse tracking: " + (process.env.PUKU_CLI_DISABLE_MOUSE ? "disabled" : "enabled"));
    lines.push("- mouse clicks: " + (process.env.PUKU_CLI_DISABLE_MOUSE_CLICKS ? "disabled" : "enabled"));
    lines.push("- keybinding customization: " + (keybindingEnabled() ? "enabled" : "disabled (patch not applied)"));
    lines.push("- sandbox: " + (process.env.PUKU_SANDBOX_ENABLED ? "env-enabled" : "default"));
    lines.push("");
    lines.push("Run \`puku-powerpack doctor\` in a shell for the full report.");
    return lines.join("\\n");
  }

  function keybindingsReport() {
    var enabled = false;
    try { enabled = keybindingEnabled(); } catch (e) {}
    var lines = ["**Keybinding customization**", ""];
    lines.push("- status: " + (enabled ? "**enabled**" : "**disabled** — the patch was not applied or the CLI changed"));
    lines.push("- file: \`~/.puku-cli/keybindings.json\`");
    lines.push("");
    if (!enabled) {
      lines.push("Apply the patch to enable it:");
      lines.push("");
      lines.push("\`\`\`");
      lines.push("puku-powerpack patch");
      lines.push("\`\`\`");
      return lines.join("\\n");
    }
    lines.push("Example (Chat context):");
    lines.push("");
    lines.push("\`\`\`json");
    lines.push('{ "bindings": [ { "context": "Chat", "bindings": { "ctrl+alt+m": "command:mode" } } ] }');
    lines.push("\`\`\`");
    return lines.join("\\n");
  }

  function mouseReport(api) {
    var lines = ["**Mouse**", ""];
    var tracking = !process.env.PUKU_CLI_DISABLE_MOUSE;
    var clicks = !process.env.PUKU_CLI_DISABLE_MOUSE_CLICKS;
    lines.push("- tracking: " + (tracking ? "enabled" : "disabled"));
    lines.push("- click dispatch: " + (clicks ? "enabled" : "disabled"));
    lines.push("");
    lines.push("Note: mouse reporting is enabled by the terminal (SGR mode 1006).");
    lines.push("Most terminals enable it automatically for full-screen apps.");
    lines.push("");
    lines.push("Switch it off entirely with \`PUKU_CLI_DISABLE_MOUSE=1 puku-cli\`.");
    return lines.join("\\n");
  }

  function call(argsRaw, ctx) {
    var raw = (argsRaw || "").trim();
    var api = ctx || {};
    var lower = raw.toLowerCase();

    // ---- /pp family -------------------------------------------------------
    // The CLI resolves the command name at the first space and passes the rest
    // as the argument, so "/pp mouse off" arrives here as "pp mouse off".
    if (lower === "pp" || lower.indexOf("pp ") === 0) {
      var sub = lower.replace(/^pp\\s*/, "").trim();

      if (sub === "doctor") return { type: "text", value: doctorReport(ctx, api) };
      if (sub === "keybindings") return { type: "text", value: keybindingsReport() };
      if (sub === "mouse") return { type: "text", value: mouseReport(api) };
      if (sub === "mouse off") {
        process.env.PUKU_CLI_DISABLE_MOUSE = "1";
        return { type: "text", value: "Mouse tracking disabled for this session." };
      }
      if (sub === "mouse clicks-only" || sub === "mouse clicks off") {
        delete process.env.PUKU_CLI_DISABLE_MOUSE;
        process.env.PUKU_CLI_DISABLE_MOUSE_CLICKS = "1";
        return { type: "text", value: "Mouse tracking on, click dispatch off (hover + scroll still work)." };
      }
      if (sub === "mouse on") {
        delete process.env.PUKU_CLI_DISABLE_MOUSE;
        delete process.env.PUKU_CLI_DISABLE_MOUSE_CLICKS;
        return { type: "text", value: "Mouse tracking and click dispatch enabled for this session." };
      }
      if (sub === "mode list") return { type: "text", value: modeList() };
      if (sub === "mode reset") return call("default", ctx);
      if (sub.indexOf("mode ") === 0) return call(sub.slice(5).trim(), ctx);
      if (sub === "mode") return call("", ctx);

      if (!sub) return { type: "text", value: buildHelp() };
      return { type: "text", value: "Unknown subcommand: \`" + raw + "\`\\n\\n" + buildHelp() };
    }

    // ---- /mode family ------------------------------------------------------
    if (!raw) {
      var st0 = api.getAppState ? api.getAppState() : null;
      var cur0 = currentMode((st0 && st0.toolPermissionContext) || ctx || {});
      return { type: "text", value: "Current mode: **" + cur0 + "** — " + (LABEL[cur0] || cur0) + "\\n\\n" + modeList() };
    }

    if (lower === "list" || lower === "help" || lower === "?") {
      return { type: "text", value: modeList() };
    }

    if (lower === "reset") {
      return call("default", ctx);
    }

    var target = ALIAS[lower.replace(/\\s+/g, "")];
    if (!target) {
      return { type: "text", value: "Unknown mode: \`" + raw + "\`\\n\\n" + modeList() };
    }

    var state = api.getAppState ? api.getAppState() : null;
    var tctx = (state && state.toolPermissionContext) || {};

    // ---- safety gates (mirrors the bundled UI) -----------------------------
    if (target === "bypassPermissions") {
      if (isDisabled("disableBypassPermissionsMode")) {
        return { type: "text", value: "Bypass Permissions is disabled in settings (\`permissions.disableBypassPermissionsMode\`)." };
      }
      if (tctx.isBypassPermissionsModeAvailable === false) {
        return {
          type: "text",
          value: "Cannot switch to bypassPermissions: this session was not launched with \`--god-mode\`.\\n\\nRestart with:\\n\`\`\`\\npuku-cli --god-mode\\n\`\`\`"
        };
      }
    }

    if (target === "auto") {
      if (isDisabled("disableAutoMode")) {
        return { type: "text", value: "Autopilot is disabled in settings (\`permissions.disableAutoMode\`)." };
      }
      if (tctx.isAutoModeAvailable === false) {
        return {
          type: "text",
          value: "Cannot switch to autopilot (\`auto\`): it is unavailable for the current model, or the circuit breaker is tripped.\\n\\nAutopilot requires a first-party login or a \`puku-*\` / \`claude-opus-4-6\` / \`claude-sonnet-4-6\` model."
        };
      }
    }

    try {
      api.setAppState(function (s) {
        var c = s.toolPermissionContext || {};
        if (c.mode === target) return s;
        var next = { ...c, mode: target };
        if (target === "auto") next.isAutoModeAvailable = true;
        return { ...s, toolPermissionContext: next };
      });
    } catch (err) {
      return { type: "text", value: "Failed to change mode: " + (err && err.message ? err.message : String(err)) };
    }

    var persisted = "";
    try {
      if (typeof Bn === "function") {
        Bn("userSettings", { permissions: { defaultMode: target } });
        persisted = "\\n\\nSaved as the default mode for new sessions (~/.puku-cli/settings.json).";
      }
    } catch (err) {
      persisted = "\\n\\n_(Could not persist to settings.json: " + (err && err.message ? err.message : String(err)) + ")_";
    }

    return {
      type: "text",
      value: "Mode set to **" + target + "** — " + (LABEL[target] || target) + "." + persisted
    };
  }

  return {
    type: "local",
    name: "mode",
    aliases: ["permissions", "perm", "pp"],
    description: "Switch permission mode (auto/plan/manual/acceptEdits/dontAsk/bypass) — /pp for powerpack diagnostics",
    argumentHint: "[mode|list|reset] | pp [doctor|mouse|keybindings]",
    supportsNonInteractive: true,
    load: function () {
      return Promise.resolve({ call: call });
    }
  };
})();
`;

export default {
  name: NAME,
  description: '/mode and /pp slash commands for permission mode + powerpack diagnostics',
  marker: MARKER,
  required: false,

  apply(src) {
    if (src.includes(MARKER)) return null;

    if (!src.includes(IIFE_ANCHOR)) {
      const e = new Error(`IIFE anchor "${IIFE_ANCHOR}" not found`);
      e.name = 'AnchorError';
      throw e;
    }

    // Exactly one registry variant must be present.
    const present = REGISTRY_ANCHORS.filter((a) => src.includes(a));
    if (present.length !== 1) {
      const e = new Error(
        `slash-command registry anchor found ${present.length} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }
    const registryAnchor = present[0];
    if (src.split(registryAnchor).length - 1 !== 1) {
      const e = new Error(`slash-command registry anchor is not unique`);
      e.name = 'AnchorError';
      throw e;
    }

    let out = src;

    // ---- remove a previous legacy patch, if any -----------------------------
    let removedLegacy = false;
    if (out.includes(LEGACY_FLAG)) {
      const startIdx = out.indexOf(LEGACY_IMPL_START);
      const endMarkerIdx = out.indexOf(LEGACY_IMPL_END);
      if (startIdx !== -1 && endMarkerIdx !== -1 && endMarkerIdx > startIdx) {
        // Find the end of the legacy command object literal.
        const objStart = endMarkerIdx;
        const objEnd = out.indexOf('};', objStart);
        if (objEnd !== -1) {
          out = out.slice(0, startIdx) + out.slice(objEnd + 2);
          removedLegacy = true;
        }
      } else if (out.includes(LEGACY_IMPL_END)) {
        // The command object is present but the standalone `_call` helper is
        // not (a slightly different legacy layout). Remove just the object.
        const objStart = out.indexOf(LEGACY_IMPL_END);
        const objEnd = out.indexOf('};', objStart);
        if (objEnd !== -1) {
          out = out.slice(0, objStart) + out.slice(objEnd + 2);
          removedLegacy = true;
        }
      } else {
        // Could not locate the legacy block boundaries — refuse rather than
        // leaving two competing implementations in the bundle.
        const e = new Error(
          'a previous `puku_mode_command_v1` patch is present but its block could not be located safely'
        );
        e.name = 'AnchorError';
        throw e;
      }
    }

    // ---- inject the new implementation --------------------------------------
    const at = out.indexOf(IIFE_ANCHOR) + IIFE_ANCHOR.length;
    out = out.slice(0, at) + '\n' + IMPL + '\n' + out.slice(at);

    // ---- register the command ------------------------------------------------
    out = out.replace(
      registryAnchor,
      'xZt=an(()=>[vXr,puku_powerpack_cmd_v1,U2o,JLo,'
    );

    const notes = ['Adds `/mode` and `/pp` slash commands with the same safety gates as the bundled UI'];
    if (removedLegacy) notes.push('Replaced the previous `puku_mode_command_v1` patch');

    return { src: out, notes };
  },
};
