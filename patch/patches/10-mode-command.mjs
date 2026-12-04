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

  // The first word of every /pp subcommand. Used to recognise a /pp request
  // that arrives WITHOUT the "pp" prefix — which is what happens when the
  // user types "/pp doctor", because the CLI matches the "pp" alias and
  // hands us only the remainder ("doctor").
  var PP_HEADS = [
    "doctor", "keybindings", "mouse", "godmode", "sandbox", "replay",
    "dragdrop", "drag-drop", "dnd", "mode",
    "where", "tasks", "diff", "why",
    "hosts", "secrets", "model",
    "swarm", "team", "teams",
    "theme"
  ];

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

  // Read the persisted settings.json from disk.
  //
  // The in-scope userSettings object that the bundle keeps around does NOT
  // reliably carry the permissions sub-tree, so a report built from it
  // shows "0 allow rules" on a configuration that has dozens. The file on
  // disk is authoritative -- it is what the CLI itself reads when it
  // evaluates the rules -- so that is what we read.
  //
  // The bundle is an ES module, so there is no require; we use a dynamic
  // import(), which works in ESM and does not depend on any minified symbol
  // staying put across upstream releases.
  //
  // PUKU_CONFIG_DIR wins when set, matching the bundle's own config-dir
  // helper, so a custom config location is honoured.
  var __settingsPromise = null;
  async function loadSettingsFile() {
    try {
      var dir = process.env.PUKU_CONFIG_DIR;
      if (!dir) { var os = await import("os"); dir = os.homedir() + "/.puku-cli"; }
      var fs = await import("fs");
      var path = await import("path");
      var file = path.join(dir, "settings.json");
      if (!fs.existsSync(file)) return null;
      var parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) { return null; }
  }
  function readSettingsFileAsync() {
    if (!__settingsPromise) __settingsPromise = loadSettingsFile();
    return __settingsPromise;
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
      "- \`/pp godmode\` — godmode availability + how to enable it",
      "- \`/pp sandbox\` — sandbox state + the UAC-elevation fix",
      "- \`/pp dragdrop <on|off>\` — drag-and-drop file support",
      "- \`/pp replay\` — replay browser status (open it with \`/replay\`)",
      "- \`/pp mouse <on|off|clicks-only>\` — mouse tracking control",
      "- \`/pp keybindings\` — keybinding customization status",
      "- \`/pp where\` — cwd, config dir, session and integration status",
      "- \`/pp tasks\` — background tasks, todos and file tracking",
      "- \`/pp diff\` — files edited in this session",
      "- \`/pp why\` — why the current permission mode behaves as it does",
      "- \`/pp hosts\` — the configured remote hosts",
      "- \`/pp secrets\` — the stored secret names (never the values)",
      "- \`/pp model\` — extra models, guardrail tiers and profiles",
      "- \`/pp model on|off\` — enable or disable the extra models",
      "- \`/pp model profile <name>\` — apply a named model profile",
      "- \`/pp model tier <name>\` — apply a guardrail tier",
      "- \`/pp swarm\` — the agent-team gate state and the available teams",
      "- \`/pp theme\` — the theme presets and the active palette",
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
    lines.push("- godmode available: " + (godmodeAvailable(ctx, api) ? "**yes**" : "no — relaunch with \`puku-godmode\`"));
    lines.push("- drag-and-drop: " + (dragDropEnabled() ? "enabled" : "disabled"));
    lines.push("- replay browser: " + (replayEnabled() ? "enabled" : "disabled"));
    lines.push("- extra models: " + (modelsEnabled() ? "enabled" : "disabled"));
    lines.push("");
    lines.push("Run \`puku-powerpack doctor\` in a shell for the full report.");
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // Feature availability probes
  // ------------------------------------------------------------------
  function dragDropEnabled() {
    // The drag-drop patch reads this same variable at paste time.
    return process.env.PUKU_POWERPACK_DRAGDROP !== "off";
  }

  function replayEnabled() {
    return process.env.PUKU_POWERPACK_REPLAY !== "off";
  }

  function godmodeAvailable(ctx, api) {
    try {
      var st = api && api.getAppState ? api.getAppState() : null;
      var tctx = (st && st.toolPermissionContext) || ctx || {};
      if (tctx.isBypassPermissionsModeAvailable) return true;
      // Fall back to the launch argv — the flag may not have been recorded
      // into the app state yet.
      var argv = (process.argv || []).join(" ");
      return argv.indexOf("--allow-god-mode") !== -1 || argv.indexOf("--god-mode") !== -1;
    } catch (e) {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // /pp godmode
  // ------------------------------------------------------------------
  function godmodeReport(ctx, api) {
    var lines = ["**Godmode**", ""];
    var available = godmodeAvailable(ctx, api);
    var st = null;
    try { st = api && api.getAppState ? api.getAppState() : null; } catch (e) {}
    var tctx = (st && st.toolPermissionContext) || ctx || {};
    var cur = currentMode(tctx);

    lines.push("- current mode: \`" + cur + "\`");
    lines.push("- godmode available: " + (available ? "**yes**" : "**no**"));
    lines.push("");
    if (!available) {
      lines.push("Godmode is **not** available in this session. Relaunch with:");
      lines.push("");
      lines.push("\`\`\`");
      lines.push("puku-godmode");
      lines.push("\`\`\`");
      lines.push("");
      lines.push("That starts the CLI with \`--allow-god-mode\`, which makes godmode");
      lines.push("reachable via Shift+Tab — without activating it immediately.");
      lines.push("Use \`puku-god\` for \`--god-mode\` (godmode ON at startup).");
    } else {
      lines.push("Press **Shift+Tab** to cycle into it:");
      lines.push("");
      lines.push("\`default → acceptEdits → plan → dontAsk → bypassPermissions → auto\`");
      lines.push("");
      lines.push("Unusable modes are skipped instead of trapping the cycle.");
      lines.push("");
      lines.push("Note: the destructive-command \`deny\` list and the pre-bash guard hook");
      lines.push("still apply in godmode — it removes approval prompts, not the guard rails.");
    }
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // /pp dragdrop
  // ------------------------------------------------------------------
  function dragDropReport() {
    var on = dragDropEnabled();
    var lines = ["**Drag-and-drop file support**", ""];
    lines.push("- status: " + (on ? "**enabled**" : "**disabled**"));
    lines.push("- applies to: Windows Terminal, Ghostty, ConEmu");
    lines.push("");
    if (on) {
      lines.push("Dragging a file into the terminal inserts an \`@path\` mention");
      lines.push("instead of a raw quoted path. Directory drops and multi-file");
      lines.push("drops keep the original plain-text behaviour.");
      lines.push("");
      lines.push("Disable for this session with \`/pp dragdrop off\`.");
    } else {
      lines.push("Disabled for this session. Re-enable with \`/pp dragdrop on\`.");
    }
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // /pp hosts
  // ------------------------------------------------------------------
  // The host table lives in ~/.puku-cli/hosts.json and the SSH aliases in
  // ~/.ssh/config. This reports the managed table only — the full
  // resolution order (managed -> ssh config -> raw) is what the
  // puku-hosts CLI implements, and this view stays a quick summary.
  //
  // No secret is ever shown here: a host entry holds an address, a user,
  // a port and an identity-file PATH — never a key or a password.
  function hostsReport() {
    var lines = ["**Remote hosts**", ""];
    var home = process.env.PUKU_HOME;
    var hosts = [];
    if (!home) {
      var homeDir = process.env.USERPROFILE || process.env.HOME || "";
      home = homeDir ? homeDir + "/.puku-cli" : "";
    }
    try {
      // The bundle is an ES module, so there is no require. ut() is the
      // bundle's ESM-safe fs accessor (function ut(){return Cps}).
      var fs = ut();
      var file = home + "/hosts.json";
      if (home && fs.existsSync(file)) {
        var parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (parsed && Array.isArray(parsed.hosts)) hosts = parsed.hosts;
      }
    } catch (e) { /* fall through to the empty case */ }

    if (!hosts.length) {
      lines.push("No managed hosts configured.");
      lines.push("");
      lines.push("Add one with:");
      lines.push("");
      lines.push("\`\`\`");
      lines.push("puku-hosts add prod 10.0.0.5 user=root port=2222");
      lines.push("\`\`\`");
      lines.push("");
      lines.push("Aliases from \`~/.ssh/config\` are picked up automatically.");
      return lines.join("\\n");
    }

    lines.push("| name | address | user | port | source |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (var i = 0; i < hosts.length; i++) {
      var h = hosts[i];
      var user = h.user || "-";
      var port = h.port || 22;
      var addr = h.host || "-";
      lines.push("| \`" + h.name + "\` | " + addr + " | " + user + " | " + port + " | managed |");
    }
    lines.push("");
    lines.push("Reachability dashboard: \`puku-hosts status\`");
    lines.push("Run a command: \`puku-hosts exec <name> -- <cmd>\`");
    lines.push("");
    lines.push("Destructive commands are refused locally, using the same deny list");
    lines.push("as the pre-bash guard — nothing is sent over the wire.");
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // /pp secrets
  // ------------------------------------------------------------------
  // Only the NAMES are listed. A secret value is never rendered here, and
  // never appears in an error message — the puku-secrets get <name>
  // command is the only path to a value, and it prints to stdout so it
  // can be piped.
  function secretsReport() {
    var lines = ["**Secret store**", ""];
    var home = process.env.PUKU_HOME;
    var backend = "unknown";
    var names = [];

    if (!home) {
      var homeDir = process.env.USERPROFILE || process.env.HOME || "";
      home = homeDir ? homeDir + "/.puku-cli" : "";
    }

    try {
      // The bundle is an ES module, so there is no require. ut() is the
      // bundle's ESM-safe fs accessor (function ut(){return Cps}).
      var fs = ut();
      var settingsFile = home + "/settings.json";
      if (home && fs.existsSync(settingsFile)) {
        var st = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
        if (st && st.credentials && st.credentials.backend) backend = st.credentials.backend;
      }
      // The plaintext store is the only one whose names we can read
      // without a backend round trip; the encrypted ones need the
      // puku-secrets CLI, which knows how to talk to each backend.
      var credFile = home + "/.credentials.json";
      if (home && fs.existsSync(credFile)) {
        var data = JSON.parse(fs.readFileSync(credFile, "utf8"));
        if (data && typeof data === "object") names = Object.keys(data);
      }
      var dpapiFile = home + "/.credentials.dpapi.json";
      if (!names.length && home && fs.existsSync(dpapiFile)) {
        var dp = JSON.parse(fs.readFileSync(dpapiFile, "utf8"));
        if (dp && typeof dp === "object") names = Object.keys(dp);
      }
    } catch (e) { /* fall through */ }

    lines.push("- backend: \`" + backend + "\`");
    lines.push("- stored secrets: **" + names.length + "**");
    lines.push("");
    if (names.length) {
      for (var i = 0; i < names.length; i++) lines.push("- \`" + names[i] + "\`");
      lines.push("");
    }
    lines.push("Only names are shown — values are never printed by a report.");
    lines.push("");
    lines.push("Manage them with \`puku-secrets\` (list / set / get / delete / backend).");
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // /pp model
  // ------------------------------------------------------------------
  // The model switcher extras.
  //
  // The bundle already ships a /model command with a hard-coded
  // allowlist. The powerpack patch (96-model-profiles) adds the models
  // that were already present in the provider registry but were not
  // reachable, plus a set of pp-* guardrail tiers.
  //
  // The switch is PUKU_POWERPACK_MODELS. It is OFF by default, so this
  // report says so rather than pretending the extras are available.
  var PP_MODEL_IDS = [
    "gpt-5.4",
    "gpt-5.3-codex-spark",
    "gpt-4o",
    "gemini-2.5-pro-preview-03-25"
  ];
  var PP_TIERS = {
    "pp-free": ["puku-ai-2.7"],
    "pp-standard": ["puku-ai-2.7", "puku-ai-2.8", "claude-opus-4-8", "gpt-4o"],
    "pp-fast": ["puku-ai-2.8", "gpt-4o", "gpt-5.3-codex-spark"],
    "pp-pro": ["puku-ai-2.7", "puku-ai-2.8", "claude-opus-4-8", "gpt-5.4", "gemini-2.5-pro-preview-03-25"],
    "pp-max": ["puku-ai-2.7", "puku-ai-2.8", "claude-opus-4-8", "gpt-5.4", "gpt-5.3-codex-spark", "gpt-4o", "gemini-2.5-pro-preview-03-25"]
  };
  var PP_PROFILES = {
    plan: { model: "claude-opus-4-8", tier: "pp-pro", thinking: "high", description: "Deep reasoning — architecture, design, hard bugs" },
    build: { model: "puku-ai-2.8", tier: "pp-standard", thinking: "medium", description: "The everyday workhorse — feature work, refactors" },
    fast: { model: "gpt-5.3-codex-spark", tier: "pp-fast", thinking: "low", description: "Tool loops, bulk edits, mechanical changes" },
    quick: { model: "puku-ai-2.7", tier: "pp-free", thinking: "low", description: "The cheapest model — trivial questions" },
    review: { model: "gemini-2.5-pro-preview-03-25", tier: "pp-pro", thinking: "high", description: "Large-context review — whole-repo reads" }
  };

  function modelsEnabled() {
    var v = process.env.PUKU_POWERPACK_MODELS;
    if (typeof v === "string") {
      v = v.trim().toLowerCase();
      if (v === "off" || v === "0" || v === "false" || v === "no") return false;
      if (v === "on" || v === "1" || v === "true" || v === "yes") return true;
    }
    return false;
  }

  // The per-project override lives in .puku-cli/settings.local.json under
  // a powerpack-specific key, so it cannot collide with a core setting.
  function projectModelOverride() {
    try {
      var fs = ut();
      var cwd = process.cwd();
      var file = cwd + "/.puku-cli/settings.local.json";
      if (!fs.existsSync(file)) return null;
      var parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      var pp = parsed && parsed.powerpack;
      if (!pp || typeof pp !== "object") return null;
      if (typeof pp.model !== "string" || !pp.model.trim()) return null;
      return { model: pp.model.trim(), tier: pp.tier };
    } catch (e) { return null; }
  }

  function modelReport() {
    var enabled = modelsEnabled();
    var lines = ["**Model switcher**", ""];
    lines.push("- extras enabled: " + (enabled ? "**yes**" : "no"));
    lines.push("- extra models: " + PP_MODEL_IDS.length);
    lines.push("- guardrail tiers: " + (Object.keys(PP_TIERS).length));
    lines.push("");

    var ov = projectModelOverride();
    if (ov) {
      lines.push("- project override: \`" + ov.model + "\\"" + (ov.tier ? " (" + ov.tier + ")" : ""));
      lines.push("");
    }

    if (!enabled) {
      lines.push("The extra models are OFF. Turn them on for this session with:");
      lines.push("");
      lines.push("\`/pp model on\`");
      lines.push("");
      lines.push("Or set \`PUKU_POWERPACK_MODELS=on\` in your environment.");
      lines.push("The public model list is untouched either way.");
      return lines.join("\\n");
    }

    lines.push("**Tiers**", "");
    for (var t in PP_TIERS) {
      lines.push("- \`" + t + "\` — " + PP_TIERS[t].join(", "));
    }
    lines.push("");
    lines.push("**Profiles**", "");
    for (var p in PP_PROFILES) {
      var pr = PP_PROFILES[p];
      lines.push("- \`" + p + "\` → \`" + pr.model + "\` (" + pr.tier + ", thinking: " + pr.thinking + ")");
      lines.push("  " + pr.description);
    }
    lines.push("");
    lines.push("Apply a profile with \`/pp model profile <name>\`.");
    lines.push("Switch to a tier with \`/pp model tier <name>\`.");
    lines.push("Pick any model with \`/model <id>\` — the extras are in the picker.");
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // /pp swarm
  // ------------------------------------------------------------------
  // The swarm gate is three-state, and this report mirrors the toolkit's
  // own gate exactly:
  //
  //   off       — upstream behaviour, byte-identical.
  //   read-only — the team tools, the mailbox and the shared task list
  //               work; spawning a teammate is refused.
  //   full      — everything works, including spawning teammates.
  //
  // The gate is read from the SAME settings file the bundle's helper
  // reads, so what this reports is what the CLI will actually do.
  function swarmGateState(settings) {
    try {
      var raw = process.env.PUKU_POWERPACK_SWARM;
      if (typeof raw === "string") {
        var v = raw.trim().toLowerCase();
        if (v === "off" || v === "0" || v === "false" || v === "no") return "off";
        if (v === "read-only" || v === "readonly" || v === "ro") return "read-only";
        if (v === "1" || v === "true" || v === "yes" || v === "on" || v === "full") return "full";
        return "off";
      }
      if (raw === false) return "off";
      if (raw === true) return "full";
      var s = settings;
      if (!s || typeof s !== "object") return "off";
      var block = s.powerpack && typeof s.powerpack === "object" && s.powerpack.swarm && typeof s.powerpack.swarm === "object"
        ? s.powerpack.swarm
        : (s.swarm && typeof s.swarm === "object" ? s.swarm : {});
      if (block.enabled !== true) return "off";
      if (block.spawnTeammates === true && block.acknowledgeTokenCost === true) return "full";
      return "read-only";
    } catch (e) { return "off"; }
  }

  function swarmConfigDir() {
    var dir = process.env.PUKU_CONFIG_DIR;
    if (dir) return dir;
    var homeDir = process.env.USERPROFILE || process.env.HOME || "";
    return homeDir ? homeDir + "/.puku-cli" : "";
  }

  function swarmReport() {
    var lines = ["**Swarm (agent teams)**", ""];
    var configDir = swarmConfigDir();
    var settings = null;
    try {
      var fs = ut();
      var file = configDir + "/settings.json";
      if (configDir && fs.existsSync(file)) {
        settings = JSON.parse(fs.readFileSync(file, "utf8"));
      }
    } catch (e) { settings = null; }

    var state = swarmGateState(settings);
    var label = state === "full" ? "**full**" : (state === "read-only" ? "**read-only**" : "off");
    lines.push("- gate: " + label);
    lines.push("- backend: in-process (pure JS — no tmux, no PTY, no WSL)");

    // The team definitions on disk.
    var teams = [];
    var teamErrors = [];
    try {
      var fs2 = ut();
      var teamsDir = configDir + "/teams";
      if (configDir && fs2.existsSync(teamsDir)) {
        var entries = fs2.readdirSync(teamsDir);
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].indexOf(".swarm.json") === -1) continue;
          try {
            var parsed = JSON.parse(fs2.readFileSync(teamsDir + "/" + entries[i], "utf8"));
            if (parsed && typeof parsed === "object") {
              if (!parsed.name) parsed.name = entries[i].replace(/\\.swarm\\.json$/, "");
              teams.push(parsed);
            }
          } catch (e2) {
            teamErrors.push(entries[i]);
          }
        }
      }
    } catch (e) { /* an unreadable directory is not worth failing over */ }
    teams.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });

    lines.push("- teams: " + teams.length);
    lines.push("");

    if (teams.length) {
      lines.push("| team | teammates |");
      lines.push("| --- | --- |");
      for (var t = 0; t < teams.length; t++) {
        var mates = teams[t].teammates || [];
        lines.push("| \`" + teams[t].name + "\` | " + mates.length + " |");
      }
      lines.push("");
    }

    if (state === "off") {
      lines.push("The swarm is **off**. The team tools are not available.");
      lines.push("");
      lines.push("Turn it on with:");
      lines.push("");
      lines.push("\`puku-powerpack swarm enable\`");
      lines.push("");
      lines.push("That gives you the team tools, the teammate mailbox and the");
      lines.push("shared task list. Spawning a teammate needs a second");
      lines.push("acknowledgement, because a team costs significantly more");
      lines.push("tokens than a single agent:");
      lines.push("");
      lines.push("\`puku-powerpack swarm enable --full\`");
    } else if (state === "read-only") {
      lines.push("The swarm is **read-only**. The team tools, the teammate mailbox");
      lines.push("and the shared task list work. Spawning a teammate does not.");
      lines.push("");
      lines.push("To allow spawning:");
      lines.push("");
      lines.push("\`puku-powerpack swarm enable --full\`");
    } else {
      lines.push("The swarm is **full**. The team tools, the teammate mailbox, the");
      lines.push("shared task list and teammate spawning all work.");
    }
    lines.push("");

    if (teamErrors.length) {
      lines.push("Unreadable team definitions: " + teamErrors.join(", "));
      lines.push("");
    }

    lines.push("Team templates: \`puku-powerpack swarm templates\`");
    lines.push("Create one: \`puku-powerpack swarm create <name> <template>\`");
    lines.push("");
    return lines.join("\\n");
  }

  // ------------------------------------------------------------------
  // /pp theme
  // ------------------------------------------------------------------
  // The theme-presets patch injects extra presets into the existing
  // /theme picker. There is no separate theme command to call, so this
  // report answers the questions a user actually has: is the patch
  // applied, is it disabled, and what presets did it add?
  function themeReport() {
    var lines = ["**Themes**", ""];
    var disabled = process.env.PUKU_POWERPACK_THEMES === "off";

    // The preset patch injects a hoisted helper that returns the preset
    // catalogue. If the patch is applied the helper exists; if not, it is
    // undefined and the report says so.
    var names = null;
    try {
      if (typeof pukuPowerpackThemePresets === "function") {
        var preset = pukuPowerpackThemePresets();
        names = preset && preset.names ? preset.names : null;
      }
    } catch (e) { names = null; }

    if (disabled) {
      lines.push("- presets: **disabled** (\`PUKU_POWERPACK_THEMES=off\`)");
      lines.push("");
      lines.push("The powerpack theme presets are hidden. The built-in");
      lines.push("dark/light themes are unaffected.");
      lines.push("");
      return lines.join("\\n");
    }

    if (!names || !names.length) {
      lines.push("- presets: **not installed**");
      lines.push("");
      lines.push("The theme-presets patch is not applied to this bundle.");
      lines.push("Run \`puku-powerpack install\` to add it, then restart");
      lines.push("puku-cli.");
      lines.push("");
      lines.push("The built-in \`/theme\` picker works either way.");
      lines.push("");
      return lines.join("\\n");
    }

    lines.push("- presets: **" + names.length + "**");
    lines.push("");
    for (var i = 0; i < names.length; i++) {
      lines.push("- \`" + names[i] + "\`");
    }
    lines.push("");
    lines.push("Pick one with \`/theme\` — the presets appear in the");
    lines.push("existing picker alongside dark and light.");
    lines.push("");
    return lines.join("\\n");
  }

  // Apply a profile: switch the session model to the profile's model.
  function applyProfile(name) {
    var key = String(name || "").trim().toLowerCase();
    var profile = PP_PROFILES[key];
    if (!profile) {
      var names = Object.keys(PP_PROFILES).join(", ");
      return "Unknown profile: \`" + name + "\`\\n\\nAvailable: " + names;
    }
    if (!modelsEnabled()) {
      return "The model extras are OFF. Turn them on first with \`/pp model on\`.";
    }
    // A profile's tier may narrow the choice: if the model is not in the
    // tier, the tier's first model is used instead. That keeps a profile
    // internally consistent if the tier map is edited later.
    var model = profile.model;
    var list = PP_TIERS[profile.tier];
    if (list && list.length && list.indexOf(model) === -1) model = list[0];
    setSessionModel(model);
    return "Profile \`" + key + "\` applied — model is now \`" + model + "\` (" + profile.tier + ").";
  }

  // Apply a tier: the tier is the set of models it INCLUDES, so applying
  // it means switching to the tier's FIRST model (the most capable one
  // the tier allows).
  function applyTier(name) {
    var key = String(name || "").trim().toLowerCase();
    var list = PP_TIERS[key];
    if (!list) {
      return "Unknown tier: \`" + name + "\`\\n\\nAvailable: " + Object.keys(PP_TIERS).join(", ");
    }
    if (!modelsEnabled()) {
      return "The model extras are OFF. Turn them on first with \`/pp model on\`.";
    }
    setSessionModel(list[0]);
    return "Tier \`" + key + "\` applied — model is now \`" + list[0] + "\`.";
  }

  // Set the session model.
  //
  // The bundle keeps the session model in its app state. We try the
  // state writer first and fall back to the env var the bundle reads at
  // startup, so a switch works even if the state shape changed.
  function setSessionModel(model) {
    try {
      if (typeof apiSetModel === "function") { apiSetModel(model); return; }
    } catch (e) { /* fall through */ }
    try {
      if (typeof userSettings !== "undefined" && userSettings) {
        userSettings.model = model;
      }
    } catch (e) { /* fall through */ }
    process.env.PUKU_AI_MODEL = model;
  }

  // ------------------------------------------------------------------
  // /pp sandbox
  // ------------------------------------------------------------------
  // Read the persisted settings.json from disk.
  //
  // We do this rather than reading an in-memory settings object because the
  // object the bundle keeps in scope does NOT necessarily carry the
  // sandbox sub-tree: the CLI's own sandbox code reads the persisted
  // settings (sandbox.windows.srtWin.path) when it renders the
  // Dependencies panel, so that is the file we must agree with.
  //
  // The bundle is an ES module, so there is no require. We use a dynamic
  // import(), which is available in ESM and does not depend on any
  // minified symbol staying put across upstream releases.
  //
  // PUKU_CONFIG_DIR wins when set, matching the bundle's own config-dir
  // helper, so a custom config location is honoured.
  var __sandboxSettingsPromise = null;
  async function loadSandboxSettings() {
    try {
      var dir = process.env.PUKU_CONFIG_DIR;
      if (!dir) {
        var os = await import("os");
        dir = os.homedir() + "/.puku-cli";
      }
      var fs = await import("fs");
      var path = await import("path");
      var file = path.join(dir, "settings.json");
      if (!fs.existsSync(file)) return null;
      var parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      return parsed && typeof parsed === "object" ? parsed.sandbox || null : null;
    } catch (e) {
      return null;
    }
  }
  function readSandboxSettingsAsync() {
    if (!__sandboxSettingsPromise) __sandboxSettingsPromise = loadSandboxSettings();
    return __sandboxSettingsPromise;
  }

  async function sandboxReport() {
    var lines = ["**Sandbox**", ""];
    var envOn = !!process.env.PUKU_SANDBOX_ENABLED;
    var setting = null;
    try {
      if (typeof userSettings !== "undefined" && userSettings && userSettings.sandbox) {
        setting = userSettings.sandbox;
      }
    } catch (e) {}
    // The persisted file is authoritative for the puku-win path, so it wins.
    var persisted = await readSandboxSettingsAsync();
    if (persisted) setting = persisted;
    var on = envOn || (setting && setting.enabled === true);
    lines.push("- status: " + (on ? "**enabled**" : "**disabled**"));
    if (setting) {
      lines.push("- \`sandbox.enabled\`: " + (setting.enabled === true ? "true" : "false"));
      lines.push("- \`sandbox.failIfUnavailable\`: " + (setting.failIfUnavailable === true ? "true" : "false"));
    }

    // ---------------------------------------------------------- puku-win path
    //
    // The Dependencies panel shows a RED line when this is unset:
    //
    //   "no puku-win path configured; set windows.srtWin.path
    //    (e.g. to the exported VENDORED_PUKU_WIN_EXE constant for the
    //    packaged binary)"
    //
    // The binary DOES ship inside the npm package, but the CLI never falls
    // back to it on its own — the path has to be in settings.json. This
    // report tells the user which of the three states they are in.
    lines.push("");
    lines.push("**puku-win.exe**");
    lines.push("");
    var srtPath = null;
    try {
      var sb = setting || null;
      var win = sb && sb.windows ? sb.windows : null;
      var srt = win && win.srtWin ? win.srtWin : null;
      if (srt && typeof srt.path === "string" && srt.path) srtPath = srt.path;
    } catch (e) {}
    if (!srtPath) {
      lines.push("- path: **not configured**");
      lines.push("");
      lines.push("This is why the Dependencies panel shows a red line. The CLI");
      lines.push("does not fall back to the vendored copy on its own.");
      lines.push("");
      lines.push("Fix it with:");
      lines.push("");
      lines.push("\`\`\`");
      lines.push("puku-powerpack sandbox --repair");
      lines.push("\`\`\`");
      lines.push("");
      lines.push("That writes the resolved \`VENDORED_PUKU_WIN_EXE\` path into");
      lines.push("\`~/.puku-cli/settings.json\` under \`sandbox.windows.srtWin.path\`.");
    } else {
      var present = await srtExists(srtPath);
      lines.push("- path: \`" + srtPath + "\`");
      lines.push("- binary present: " + (present ? "**yes**" : "**no — stale path**"));
      if (!present) {
        lines.push("");
        lines.push("The path is stale (the file is gone). Run");
        lines.push("\`puku-powerpack sandbox --repair\` to refresh it.");
      }
    }

    lines.push("");
    lines.push("**Why it fails on Windows**");
    lines.push("");
    lines.push("The Windows sandbox installs WFP filters and provisions a");
    lines.push("\`puku-sandbox\` account. That needs **one UAC elevation**:");
    lines.push("");
    lines.push("\`\`\`");
    lines.push("# from an Administrator (elevated) terminal, once:");
    lines.push("puku-win.exe install");
    lines.push("\`\`\`");
    lines.push("");
    lines.push("Without that elevation the install fails with \`install_wfp_failed\`,");
    lines.push("\`install_user_failed\` or \`install_timeout\`, and every Bash call");
    lines.push("then dies with 'Sandbox failed to initialize.'");
    lines.push("");
    lines.push("Until it is installed, leave \`sandbox.enabled: false\` so Bash keeps");
    lines.push("working — the sandbox is a hardening layer, not a requirement.");
    return lines.join("\\n");
  }

  // Does the configured puku-win.exe actually exist? Used only to report a
  // stale path — a missing file is not fatal while the sandbox is disabled.
  async function srtExists(p) {
    try {
      var fs = await import("fs");
      return !!fs.existsSync(p);
    } catch (e) {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // /pp replay
  // ------------------------------------------------------------------
  function replayReport() {
    var lines = ["**Replay browser**", ""];
    lines.push("- status: " + (replayEnabled() ? "**enabled**" : "**disabled**"));
    lines.push("- open it with: \`/replay\`");
    lines.push("- filter it with: \`/replay <substring>\`");
    lines.push("");
    lines.push("Entries are grouped by category (slash commands, shell, edits,");
    lines.push("paths, questions, prompts) with timestamps and counts, and");
    lines.push("follow the active \`/theme\` palette.");
    lines.push("");
    lines.push("Enter on an entry replays it straight back into the prompt.");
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

  // ------------------------------------------------------------------
  // Session / state inspectors
  //
  // These read from getAppState() where possible so they reflect the live
  // session rather than a re-derivation. Minified upstream symbols are
  // avoided entirely -- they get renamed on any release and a report that
  // silently shows nothing is worse than no report.
  // ------------------------------------------------------------------

  function safeAppState(api) {
    try {
      if (api && typeof api.getAppState === "function") return api.getAppState() || {};
    } catch (e) { /* fall through */ }
    return {};
  }

  function configDir() {
    try {
      if (typeof kn === "function") return kn();
    } catch (e) { /* fall through */ }
    try {
      if (process.env.PUKU_CONFIG_DIR) return process.env.PUKU_CONFIG_DIR;
    } catch (e) { /* fall through */ }
    // The bundle is ESM, so require() is not available. Read the home
    // directory from the environment instead -- HOME on Git Bash/MSYS2,
    // USERPROFILE on native Windows.
    try {
      var home = process.env.USERPROFILE || process.env.HOME;
      if (home) return home + "/.puku-cli";
    } catch (e) { /* fall through */ }
    return "(unknown)";
  }

  function whereReport(api) {
    var st = safeAppState(api);
    var lines = ["**Where**", ""];
    lines.push("- cwd: \`" + process.cwd() + "\`");
    lines.push("- config dir: \`" + configDir() + "\`");
    lines.push("- node: " + process.version);
    lines.push("- platform: " + process.platform + " (" + process.arch + ")");
    var tctx = st.toolPermissionContext || {};
    lines.push("- mode: \`" + (tctx.mode || "default") + "\`");
    if (tctx.isBypassPermissionsModeAvailable !== undefined) {
      lines.push("- godmode available: " + (tctx.isBypassPermissionsModeAvailable ? "**yes**" : "no"));
    }
    if (tctx.isAutoModeAvailable !== undefined) {
      lines.push("- autopilot available: " + (tctx.isAutoModeAvailable ? "**yes**" : "no"));
    }
    if (st.fastMode !== undefined) {
      lines.push("- fast mode: " + (st.fastMode ? "on" : "off"));
    }
    var mcp = st.mcp || {};
    var mcpTools = (mcp.tools || []).length;
    var mcpClients = (mcp.clients || []).length;
    lines.push("- mcp servers: " + mcpClients + " (" + mcpTools + " tools)");
    var plugins = st.plugins || {};
    var enabledPlugins = (plugins.enabled || []).length;
    lines.push("- plugins enabled: " + enabledPlugins);
    var agentDefs = st.agentDefinitions || {};
    lines.push("- agents: " + ((agentDefs.activeAgents || []).length) + " active / " + ((agentDefs.allAgents || []).length) + " defined");
    if (st.sessionId) lines.push("- session: \`" + st.sessionId + "\`");
    return lines.join("\\n");
  }

  function tasksReport(api) {
    var st = safeAppState(api);
    var lines = ["**Tasks & Todos**", ""];

    var todos = st.todos || {};
    var todoKeys = Object.keys(todos);
    var totalTodos = 0;
    var openTodos = 0;
    todoKeys.forEach(function (k) {
      var list = todos[k];
      if (!Array.isArray(list)) return;
      totalTodos += list.length;
      list.forEach(function (t) {
        if (t && t.status !== "completed") openTodos++;
      });
    });
    lines.push("- todo lists: " + todoKeys.length);
    lines.push("- todos: " + totalTodos + " total, " + openTodos + " open");

    var tasks = st.tasks || {};
    var taskIds = Object.keys(tasks);
    lines.push("- background tasks: " + taskIds.length);
    if (taskIds.length) {
      lines.push("");
      taskIds.slice(0, 12).forEach(function (id) {
        var t = tasks[id] || {};
        var desc = t.description || t.taskDescription || t.task_type || id;
        lines.push("- \`" + id + "\` — " + (t.status || "unknown") + " — " + desc);
      });
      if (taskIds.length > 12) {
        lines.push("- ... and " + (taskIds.length - 12) + " more");
      }
    }

    var fh = st.fileHistory || {};
    var tracked = fh.trackedFiles;
    var trackedCount = tracked && typeof tracked.size === "number" ? tracked.size : 0;
    lines.push("");
    lines.push("- tracked files: " + trackedCount);
    lines.push("- file snapshots: " + ((fh.snapshots || []).length));
    return lines.join("\\n");
  }

  function diffReport(api) {
    var st = safeAppState(api);
    var fh = st.fileHistory || {};
    var tracked = fh.trackedFiles;
    var files = [];
    if (tracked && typeof tracked.forEach === "function") {
      tracked.forEach(function (v) { files.push(v); });
    } else if (Array.isArray(tracked)) {
      files = tracked.slice();
    }
    var snaps = fh.snapshots || [];

    var lines = ["**File history**", ""];
    lines.push("- tracked files: " + files.length);
    lines.push("- snapshots: " + snaps.length);
    lines.push("- sequence: " + (fh.snapshotSequence === undefined ? "?" : fh.snapshotSequence));
    if (files.length) {
      lines.push("");
      lines.push("Files touched in this session:");
      lines.push("");
      files.slice(0, 25).forEach(function (f) {
        lines.push("- \`" + f + "\`");
      });
      if (files.length > 25) {
        lines.push("- ... and " + (files.length - 25) + " more");
      }
    } else {
      lines.push("");
      lines.push("No files have been edited in this session yet.");
    }
    return lines.join("\\n");
  }

  async function whyReport(ctx, api) {
    var st = safeAppState(api);
    var tctx = st.toolPermissionContext || {};
    var mode = tctx.mode || "default";
    var lines = ["**Why you are seeing " + mode + "**", ""];

    lines.push("**Mode**");
    lines.push("");
    lines.push("- current: \`" + mode + "\` — " + (LABEL[mode] || mode));
    if (tctx.isBypassPermissionsModeAvailable !== undefined) {
      lines.push("- godmode available: " + (tctx.isBypassPermissionsModeAvailable ? "yes" : "no (launch without --god-mode / --allow-god-mode)"));
    }
    if (tctx.isAutoModeAvailable !== undefined) {
      lines.push("- autopilot available: " + (tctx.isAutoModeAvailable ? "yes" : "no (model does not support it, or the gate is off)"));
    }
    lines.push("");

    lines.push("**Gates in settings**");
    lines.push("");
    var s = (await readSettingsFileAsync()) || readUserSettings();
    var perms = (s && s.permissions) || {};
    var gateNames = ["disableBypassPermissionsMode", "disableAutoMode", "defaultMode"];
    var anyGate = false;
    gateNames.forEach(function (n) {
      if (perms[n] !== undefined) {
        anyGate = true;
        lines.push("- \`permissions." + n + "\`: \`" + perms[n] + "\`");
      }
    });
    if (!anyGate) lines.push("- (none set — all modes behave as upstream)");
    lines.push("");

    lines.push("**Allow / deny rules**");
    lines.push("");
    var allow = (perms && perms.allow) || [];
    var deny = (perms && perms.deny) || [];
    lines.push("- allow rules: " + allow.length);
    lines.push("- deny rules: " + deny.length);
    if (allow.length) {
      lines.push("");
      lines.push("The allow rules are what \`dontAsk\` matches against. Anything that");
      lines.push("does not match one of them is DENIED outright — it never falls");
      lines.push("back to a prompt.");
      lines.push("");
      allow.slice(0, 10).forEach(function (r) { lines.push("- allow \`" + r + "\`"); });
      if (allow.length > 10) lines.push("- ... and " + (allow.length - 10) + " more");
    }
    if (deny.length) {
      lines.push("");
      lines.push("Deny rules apply in every mode, including godmode:");
      deny.slice(0, 10).forEach(function (d) { lines.push("- deny \`" + d + "\`"); });
      if (deny.length > 10) lines.push("- ... and " + (deny.length - 10) + " more");
    }
    lines.push("");
    lines.push("Use \`/pp doctor\` for the full installation report,");
    lines.push("or \`puku-powerpack doctor\` in a shell for the extended one.");
    return lines.join("\\n");
  }

  // The bundle calls a "local" command as:
  //
  //     m = await (await c.load()).call(argsRaw, ctx)
  //
  // The result IS awaited, so call() may return a Promise. That matters for
  // "/pp sandbox", which reads settings.json from disk and therefore has to
  // await a dynamic import().
  async function call(argsRaw, ctx) {
    var raw = (argsRaw || "").trim();
    var api = ctx || {};
    var lower = raw.toLowerCase();

    // ---- /pp family -------------------------------------------------------
    //
    // The CLI resolves the command name at the first space and passes the REST
    // as the argument. Which means the argument's shape depends on how the
    // user typed it:
    //
    //   "/mode pp doctor"  ->  raw = "pp doctor"   (the command name is "mode")
    //   "/pp doctor"       ->  raw = "doctor"      (the CLI matched the "pp"
    //                                           ALIAS and stripped it)
    //
    // Both must work, so we try the "pp "-prefixed form first and fall back
    // to treating a bare known subcommand as a /pp request.
    var sub = null;
    if (lower === "pp" || lower.indexOf("pp ") === 0) {
      sub = lower.replace(/^pp\\s*/, "").trim();
    } else {
      // Typed via the "pp" alias: the alias itself is already gone, so we
      // match on the FIRST WORD. Matching the first word (not the whole
      // string) is what lets multi-word forms like "dragdrop off" work.
      var head = lower.split(/\\s+/)[0];
      if (PP_HEADS.indexOf(head) !== -1) sub = lower;
    }

    if (sub !== null) {
      if (sub === "doctor") return { type: "text", value: doctorReport(ctx, api) };
      if (sub === "keybindings") return { type: "text", value: keybindingsReport() };
      if (sub === "mouse") return { type: "text", value: mouseReport(api) };
      if (sub === "godmode") return { type: "text", value: godmodeReport(ctx, api) };
      if (sub === "sandbox") return { type: "text", value: await sandboxReport() };
      if (sub === "replay") return { type: "text", value: replayReport() };
      if (sub === "where") return { type: "text", value: whereReport(api) };
      if (sub === "tasks") return { type: "text", value: tasksReport(api) };
      if (sub === "diff") return { type: "text", value: diffReport(api) };
      if (sub === "why") return { type: "text", value: await whyReport(ctx, api) };
      if (sub === "hosts") return { type: "text", value: hostsReport() };
      if (sub === "secrets") return { type: "text", value: secretsReport() };
      if (sub === "model") return { type: "text", value: modelReport() };
      if (sub === "swarm" || sub === "team" || sub === "teams") {
        return { type: "text", value: swarmReport() };
      }
      if (sub === "theme") return { type: "text", value: themeReport() };
      if (sub === "model on") {
        process.env.PUKU_POWERPACK_MODELS = "on";
        return { type: "text", value: "Extra models and guardrail tiers enabled for this session.\\n\\n" + modelReport() };
      }
      if (sub === "model off") {
        process.env.PUKU_POWERPACK_MODELS = "off";
        return { type: "text", value: "Extra models and guardrail tiers disabled for this session." };
      }
      if (sub.indexOf("model profile ") === 0) {
        return { type: "text", value: applyProfile(sub.slice(14).trim()) };
      }
      if (sub.indexOf("model tier ") === 0) {
        return { type: "text", value: applyTier(sub.slice(11).trim()) };
      }
      if (sub === "dragdrop" || sub === "drag-drop" || sub === "dnd") {
        return { type: "text", value: dragDropReport() };
      }
      if (sub === "dragdrop on" || sub === "drag-drop on" || sub === "dnd on") {
        delete process.env.PUKU_POWERPACK_DRAGDROP;
        return { type: "text", value: "Drag-and-drop file support enabled for this session." };
      }
      if (sub === "dragdrop off" || sub === "drag-drop off" || sub === "dnd off") {
        process.env.PUKU_POWERPACK_DRAGDROP = "off";
        return { type: "text", value: "Drag-and-drop file support disabled for this session." };
      }
      if (sub === "dragdrop status") {
        return { type: "text", value: dragDropReport() };
      }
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
          value: "Cannot switch to bypassPermissions: this session was not launched with \`--god-mode\` or \`--allow-god-mode\`.\\n\\nRestart with:\\n\`\`\`\\npuku-godmode\\n\`\`\`\\n(\`--allow-god-mode\` — godmode available via Shift+Tab, not active)\\n\\nor:\\n\`\`\`\\npuku-god\\n\`\`\`\\n(\`--god-mode\` — godmode active immediately)"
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
    argumentHint: "[mode|list|reset] | pp [doctor|godmode|sandbox|dragdrop|replay|mouse|keybindings|where|tasks|diff|why|swarm|theme]",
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

  // The injected implementation, published so the test suite can exercise
  // the /pp report helpers directly (gate state, team listing) without
  // having to reverse-engineer them out of a patched bundle.
  __testImpl: IMPL,

  // The anchors this patch claims, published so the patcher can detect
  // that two patches are competing for the same region.
  //
  // The IIFE anchor is shared with 60-replay-browser: both inject into the
  // bundle's main IIFE body. That is safe because the two insertions are
  // INDEPENDENT — each splices its own implementation in right after the
  // anchor, so whichever applies second lands after the first. The
  // registry anchor is what actually distinguishes the two patches, so it
  // is the one published as the patch's primary `anchor`.
  anchor: REGISTRY_ANCHORS[0],
  anchors: [IIFE_ANCHOR, ...REGISTRY_ANCHORS],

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
