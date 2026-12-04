/**
 * Patch: `/replay` — a colourised, category-grouped history browser.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Registers a new `local-jsx` slash command `/replay` (aliases `history`,
 * `hist`, `repl`) that renders the user's prompt history as a browsable,
 * colourised list — grouped by category, showing the time and the command —
 * in the style of Ghostty / MobaXterm.
 *
 *     /replay              → open the browser
 *     /replay npm          → open the browser pre-filtered to "npm"
 *
 * Selecting an entry replays it: the entry's text is submitted straight back
 * into the prompt and run.
 *
 * WHY A PATCH IS NEEDED
 * ---------------------
 * The history file (`~/.puku-cli/history.jsonl`) is only reachable through
 * the Up-arrow ring buffer. There is no upstream UI for browsing it by
 * category, and the resume picker (`vat`) shows session logs rather than
 * prompt history with categories.
 *
 * INJECTION POINT
 * ---------------
 * The bundle's main IIFE body opener (`;var Hu=I(()=>{`) — the same anchor the
 * `/mode` + `/pp` patch uses — so the command closes over the bundle's own
 * helpers. Registration happens in the slash-command registry `xZt`.
 *
 * BUNDLE SYMBOLS USED
 * -------------------
 *   jJr   — async generator yielding RAW history records
 *           ({display, timestamp, project, sessionId, pastedContents})
 *           L4759. Note: `ert()` also exists but it strips `timestamp` and
 *           filters to the current project only — useless for a timeline.
 *   en    — the bundle's own single-select list component (L1764)
 *   yn    — the bundle's own modal/confirm frame component (L1418)
 *   g/w   — JSX runtime (element / fragment)              L515
 *   E     — `<Text>` host component
 *   D     — `<Box>` host component
 *   At    — Fragment
 *   tt    — the icon set (tt.tick, tt.cross, ...)
 *   pr    — registers a `call` handler on an object
 *
 * All of these are guaranteed present because the neighbouring built-in
 * `local-jsx` commands (`/theme`, `/usage`, `/rate-limit-options`) use exactly
 * the same set.
 *
 * THEME
 * -----
 * Only the 89 documented theme tokens are used — never a hardcoded RGB — so
 * the browser follows `/theme` automatically (dark / light / *-ansi /
 * *-daltonized).
 *
 *   Slash command  -> suggestion
 *   Shell          -> bashBorder
 *   Path / file    -> info
 *   Edit           -> autoAccept
 *   Question       -> chromeYellow
 *   Prompt         -> text (dimmed)
 *
 * GUARD RAILS
 * -----------
 *   - A failure inside the loader can never crash the command: every read is
 *     wrapped, and an empty history renders an explanatory screen instead.
 *   - `PUKU_POWERPACK_REPLAY=off` disables the command entirely.
 */

const NAME = 'replay-browser';
const MARKER = 'puku_powerpack_replay_browser_v1';

const IIFE_ANCHOR = ';var Hu=I(()=>{';

const REGISTRY_ANCHORS = [
  'xZt=an(()=>[vXr,puku_powerpack_cmd_v1,U2o,JLo,',
  'xZt=an(()=>[vXr,U2o,JLo,',
];

/**
 * The injected implementation.
 *
 * Written in a readable style rather than the bundle's terse minified style:
 * the patcher runs `node --check` on the result, so correctness matters more
 * than byte count, and readable code is far easier to audit later.
 *
 * IMPORTANT — template literal escaping
 * -------------------------------------
 * This string is a normal JS template literal, so:
 *   - `\\n`  becomes a literal backslash-n in the OUTPUT (what we want, since
 *     the injected code is itself JS source and needs the escape sequence);
 *   - `\\`   becomes a single backslash in the output;
 *   - `${`  would interpolate, so every `${` in the injected code is written
 *     as `\${`.
 * The injected code deliberately avoids `${}` entirely by using string
 * concatenation, which removes that whole class of bug.
 */
const IMPL = `
var puku_powerpack_replay_v1 = (function () {
  var DISABLED = process.env.PUKU_POWERPACK_REPLAY === "off";

  // ---------------------------------------------------------------------
  // Categorisation
  // ---------------------------------------------------------------------
  // Priority order matters: a prompt like "/mode plan" is a slash command
  // first and a question never, and "npm install" is shell even though it
  // also contains a path-ish token.
  // NOTE ON ESCAPING
  // ---------------
  // This implementation lives inside a template literal in the patch file,
  // so every backslash written here is processed TWICE: once by the template
  // literal, once by the JavaScript string parser, and then a third time by
  // the RegExp constructor.
  //
  //   two chars backslash-t  ->  \t in the emitted source  ->  a TAB character
  //   two chars backslash-?  ->  \? in the emitted source  ->  the string "?"
  //
  // The second case is a real bug: a backslash followed by a question mark in
  // the emitted source is an UNKNOWN escape, so the parser drops the
  // backslash and the regex becomes "/?" — an OPTIONAL question mark, which
  // matches everything.
  //
  // THE FIX
  // -------
  // A backtick cannot be used here — this whole implementation IS a template
  // literal, so a nested backtick would terminate it early. String.raw is
  // therefore unavailable too (it needs backticks).
  //
  // Instead we build the backslash from its char code:
  //
  //   var BS = String.fromCharCode(92);
  //
  // BS is a ONE-character string containing a real backslash. Concatenating
  // it into a pattern yields the two characters backslash + t in the emitted
  // source, which the JavaScript string parser then turns into a TAB —
  // exactly one level of escaping, which is what a RegExp source expects.
  //
  // Words that are unambiguous shell commands.
  //
  // Deliberately EXCLUDED: "make", "go", "type", "cat", "code", "check" and
  // similar — they are far more often ordinary English in a prompt ("make it
  // a single exe", "go to the settings") and would misfile most requests.
  // The unambiguous ones below are safe to match.
  var BS = String.fromCharCode(92);
  var SHELL_WORDS = [
    "sudo", "git", "npm", "npx", "pnpm", "yarn", "bun", "cargo", "deno",
    "docker", "kubectl", "helm", "terraform", "cd", "ls", "dir",
    "rm", "mv", "cp", "mkdir", "rmdir", "touch", "chmod", "chown", "curl",
    "wget", "ssh", "scp", "rsync", "adb", "python", "python3", "node",
    "java", "mvn", "gradle", "dotnet", "rustc", "cmake",
    "powershell", "pwsh", "winget", "choco", "scoop", "puku", "puku-cli",
    "vim", "nano", "explorer", "grep", "awk", "sed", "tar", "zip", "unzip",
    "systemctl", "service", "journalctl", "htop", "top", "man", "which",
    "where", "ping", "tracert", "netstat", "taskkill", "tasklist", "reg",
    "attrib", "icacls", "xcopy", "robocopy", "del", "copy", "move", "ren"
  ];

  // Edit verbs.
  //
  // Deliberately EXCLUDED: "add", "create", "change", "update", "make",
  // "set" — these are everyday English ("add some extra features", "change
  // the settings") and would misfile most ordinary requests. The verbs below
  // are unambiguous enough to be worth their own category.
  var EDIT_WORDS = [
    "edit", "fix", "refactor", "patch", "rewrite", "rename", "delete",
    "remove", "implement", "migrate", "debug", "optimize", "optimise",
    "cleanup", "refactor"
  ];

  var FILE_EXTENSIONS = [
    "md", "txt", "json", "yaml", "yml", "toml", "js", "ts", "tsx", "jsx",
    "mjs", "cjs", "py", "rs", "go", "java", "c", "cpp", "h", "hpp", "cs",
    "rb", "php", "sh", "ps1", "bat", "cmd", "html", "css", "scss", "sql",
    "lock", "log", "csv", "xml", "ini", "cfg", "conf"
  ];

  // Word boundary + optional trailing whitespace.
  //
  // NOTE: JavaScript regexes do NOT support POSIX character classes like
  // [[:space:]] — that syntax silently means "a character class containing
  // the letters [:space]" and matches far too much. We therefore spell out
  // whitespace explicitly.
  //
  // BS is a one-character string holding a real backslash, so the emitted
  // source contains the two characters backslash-t and the JavaScript string
  // parser turns that into a TAB — exactly one level of escaping, which is
  // correct for a RegExp source.
  //
  // PUKU_WS is a CHARACTER CLASS: whitespace of any kind, INCLUDING the
  // ordinary space. A class that only listed tab/CR/LF would fail to match
  // "npm run build", because the separator there is a space.
  //
  // Every escape is spelled with BS so the count of backslashes is exact:
  //   BS + "t"  ->  the two characters backslash-t in the emitted source
  //   " "      ->  an ordinary space, no escaping needed
  var PUKU_WS = "[ " + BS + "t" + BS + "r" + BS + "n]";
  var PUKU_WS_ONE = BS + "s";

  function wordBoundary(w) {
    return "(^|[^A-Za-z0-9_])" + w + "([^A-Za-z0-9_]|$)";
  }

  // Shell: the text must START with one of the shell words, and the word must
  // be followed by whitespace (or the end of the string). Requiring whitespace
  // is what stops "make it a single exe" from being classified as a shell
  // command when "make" is actually an English word.
  var SHELL_RE = new RegExp(
    "^(" +
      SHELL_WORDS.map(function (w) {
        return w + "(" + PUKU_WS + "|$)";
      }).join("|") +
      ")"
  );

  // Edit: any edit verb anywhere in the text.
  var EDIT_RE = new RegExp(
    EDIT_WORDS.map(function (w) {
      return wordBoundary(w);
    }).join("|"),
    "i"
  );

  // Path / file: a Windows drive letter, a UNC path, a home-relative path,
  // a POSIX absolute path, or a KNOWN file extension.
  //
  // The extension alternative is written as TWO nested groups — the dot must
  // apply to EVERY extension, not just the first one, and the whole
  // extension must be followed by a non-word character so that "hello" does
  // not match the "h" in ".html" by accident.
  var PATH_RE = new RegExp(
    "([A-Za-z]:[" + BS + BS + "/])" + //  C:\ or C:/
      "|(" + BS + BS + "/" + BS + BS + "/)" + //  //server/share
      "|(~/[A-Za-z0-9_.-])" + //     ~/thing
      "|(/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-])" + // /usr/local
      "|(" + BS + ".(?:" +
      FILE_EXTENSIONS.join("|") +
      ")(?![A-Za-z0-9]))" //        .md .json ... not followed by a word char
  );

  // A trailing "?" marks a question.
  //
  // The pattern must reach the RegExp constructor as  \?  (an escaped literal
  // question mark). Written as a plain string it would arrive as  ?  — an
  // UNKNOWN JavaScript escape that the parser silently collapses to a bare
  // "?", turning the pattern into "/?" and matching every string.
  //
  // The trailing whitespace is allowed AFTER the "?" so that "why? " (a
  // question with a trailing space) still classifies as a question.
  var QUESTION_RE = new RegExp(BS + "?" + PUKU_WS + "*$");

  // Collapse runs of whitespace.
  //
  // NOTE: this one carries the "g" flag, so it is STATEFUL — a previous
  // .replace() leaves lastIndex mid-string and the next .replace() starts
  // from there. It is only ever used with String.replace(), which resets
  // lastIndex for a global regex, so the statefulness is harmless here.
  var WHITESPACE_RE = new RegExp(PUKU_WS + "+", "g");

  var CATEGORIES = [
    { key: "slash", label: "SLASH COMMANDS", color: "suggestion" },
    { key: "shell", label: "SHELL", color: "bashBorder" },
    { key: "edit", label: "EDITS", color: "autoAccept" },
    { key: "path", label: "PATHS / FILES", color: "info" },
    { key: "question", label: "QUESTIONS", color: "chromeYellow" },
    { key: "prompt", label: "PROMPTS", color: "text" }
  ];

  function categorise(text) {
    var t = (text || "").trim();
    if (!t) return "prompt";
    if (t.charAt(0) === "/") return "slash";
    if (SHELL_RE.test(t)) return "shell";
    if (EDIT_RE.test(t)) return "edit";
    // A trailing "?" wins over the path check — "why does src/main.ts fail?"
    // is a question, not a path reference.
    if (QUESTION_RE.test(t)) return "question";
    if (PATH_RE.test(t)) return "path";
    return "prompt";
  }

  // ---------------------------------------------------------------------
  // Timestamp helpers
  // ---------------------------------------------------------------------
  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function hhmm(ts) {
    try {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return "--:--";
      return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    } catch (e) {
      return "--:--";
    }
  }

  function dayLabel(ts) {
    try {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return "";
      var now = new Date();
      var sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
      if (sameDay) return "TODAY";
      var y = new Date(now.getTime() - 86400000);
      var wasYesterday =
        d.getFullYear() === y.getFullYear() &&
        d.getMonth() === y.getMonth() &&
        d.getDate() === y.getDate();
      if (wasYesterday) return "YESTERDAY";
      var months = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];
      return months[d.getMonth()] + " " + d.getDate();
    } catch (e) {
      return "";
    }
  }

  // ---------------------------------------------------------------------
  // History loading
  // ---------------------------------------------------------------------
  // Uses the bundle's own 'jJr()' generator, which yields the RAW records
  // (including 'timestamp') — unlike 'ert()', which strips the timestamp and
  // scopes to the current project.
  async function loadEntries() {
    var out = [];
    try {
      if (typeof jJr !== "function") return out;
      var seen = Object.create(null);
      var guard = 0;
      for await (var rec of jJr()) {
        guard++;
        if (guard > 2000) break;
        if (!rec || typeof rec.display !== "string") continue;
        var text = rec.display.trim();
        if (!text) continue;
        var ts = typeof rec.timestamp === "number" ? rec.timestamp : 0;
        var key = ts + "|" + text;
        if (seen[key]) continue;
        seen[key] = true;
        out.push({
          text: text,
          timestamp: ts,
          project: rec.project || "",
          sessionId: rec.sessionId || "",
          category: categorise(text)
        });
      }
    } catch (e) {
      // A malformed history file must never break the command.
    }
    // Newest first.
    out.sort(function (a, b) {
      return (b.timestamp || 0) - (a.timestamp || 0);
    });
    return out;
  }

  // ---------------------------------------------------------------------
  // Grouping
  // ---------------------------------------------------------------------
  function group(entries) {
    var days = [];
    var dayIndex = Object.create(null);

    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var day = dayLabel(e.timestamp);
      // The bucket index is tested for UNDEFINED, not for truthiness.
      // A truthiness test breaks on the very first bucket, whose index is
      // 0 — and on the "" label produced by an invalid timestamp, whose
      // index is also 0. Both cases would create a NEW bucket on every
      // entry, so the group would never accumulate anything.
      if (dayIndex[day] === undefined) {
        dayIndex[day] = days.length;
        days.push({ label: day, categories: Object.create(null), order: [] });
      }
      var dayBucket = days[dayIndex[day]];

      var cat = e.category;
      if (dayBucket.categories[cat] === undefined) {
        dayBucket.categories[cat] = [];
        dayBucket.order.push(cat);
      }
      dayBucket.categories[cat].push(e);
    }

    // Order categories inside each day by the canonical CATEGORIES order.
    for (var d = 0; d < days.length; d++) {
      var ord = days[d].order.slice().sort(function (a, b) {
        var ia = CATEGORIES.findIndex(function (c) { return c.key === a; });
        var ib = CATEGORIES.findIndex(function (c) { return c.key === b; });
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      days[d].order = ord;
    }
    return days;
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------
  function truncate(s, n) {
    if (!s) return "";
    s = s.replace(WHITESPACE_RE, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }

  function padEnd(s, n) {
    s = String(s);
    while (s.length < n) s += " ";
    return s;
  }

  function padStart(s, n) {
    s = String(s);
    while (s.length < n) s = " " + s;
    return s;
  }

  // A "gutter" row: time on the left, text on the right.
  function row(time, text, color, focused) {
    var kids = [
      g(E, { key: "t", color: focused ? "inverseText" : "secondary", children: padEnd(time, 5) }),
      g(E, {
        key: "s",
        color: focused ? "inverseText" : color,
        bold: !!focused,
        children: truncate(text, 96)
      })
    ];
    return g(D, { key: "r", gap: 1, children: kids });
  }

  function sectionHeader(label, count) {
    var bar = "─".repeat(Math.max(0, 46 - label.length));
    return g(D, {
      key: "h",
      gap: 1,
      children: [
        g(E, { key: "l", color: "sectionLabel", bold: true, children: "  " + label }),
        g(E, { key: "b", color: "border", children: bar }),
        g(E, { key: "c", color: "subtle", children: padStart(String(count), 3) })
      ]
    });
  }

  function emptyScreen(filter) {
    return g(D, {
      flexDirection: "column",
      gap: 1,
      children: [
        g(E, { color: "sectionLabel", bold: true, children: "  REPLAY" }),
        g(E, { color: "subtle", children: "" }),
        g(E, {
          color: "warning",
          children: filter
            ? "  No history entries match “" + filter + "”."
            : "  No history entries yet — they appear here once you send your first message."
        }),
        g(E, { color: "subtle", children: "" }),
        g(E, { dimColor: true, children: "  ↑↓ navigate · enter replay · esc close" })
      ]
    });
  }

  // ---------------------------------------------------------------------
  // React hooks
  // ---------------------------------------------------------------------
  //
  // WHY THE MINIFIED HOOK SYMBOLS AND NOT A GLOBAL 'React'
  // ------------------------------------------------------
  // The bundle IS a React/Ink application, but React is fully inlined: the
  // namespace object is never bound to a global, and there is no 'React'
  // identifier anywhere in the bundle. An earlier version of this patch
  // looked for 'React.useState' and therefore ALWAYS failed, so /replay
  // reported "could not resolve the React hooks" and never rendered.
  //
  // The bundle's React runtime is imported at module scope and re-exported
  // under minified aliases:
  //
  //   se  -> useState
  //   Ue  -> useRef
  //   Wt  -> useMemo
  //   Ze  -> useCallback
  //   Ce  -> useEffect
  //
  // Those are module-level 'var' bindings, declared BEFORE the injection
  // point (';var Hu=I(()=>{'), so they are in scope inside the injected
  // implementation. We reference them directly and defensively: if a
  // future bundle renames them, the reference is 'undefined' and we fall
  // back to a filter that is driven only by the initial argument instead
  // of crashing the command.
  //
  // The fallback keeps the command usable — the list still renders and the
  // user can still pick an entry — it just does not filter live.
  function useStateSafe(initial) {
    try {
      if (typeof se === "function") return se(initial);
    } catch (e) { /* not in scope */ }
    return [initial, function () {}];
  }

  function useRefSafe(initial) {
    try {
      if (typeof Ue === "function") return Ue({ current: initial });
    } catch (e) { /* not in scope */ }
    return { current: initial };
  }

  function useEffectSafe(effect, deps) {
    try {
      if (typeof Ce === "function") return Ce(effect, deps);
    } catch (e) { /* not in scope */ }
    return undefined;
  }

  // ---------------------------------------------------------------------
  // The browser component
  // ---------------------------------------------------------------------
  //
  // WHY A COMPONENT AND NOT A PLAIN 'en' LIST
  // ------------------------------------------
  // The bundle's 'en' component has NO filter support. Its complete prop
  // surface is:
  //
  //   {isDisabled, hideIndexes, visibleOptionCount, highlightText, options,
  //    defaultValue, onCancel, onChange, onFocus, defaultFocusValue, layout,
  //    disableSelection, inlineDescriptions, onUpFromFirstItem,
  //    onDownFromLastItem, onInputModeToggle, onOpenEditor, onImagePaste,
  //    pastedContents, onRemoveImage}
  //
  // There is no 'filter' prop, no 'searchable' prop and no way to render a
  // custom row. Filtering has to happen in the CALLER, and the caller has to
  // re-render the list as the filter changes.
  //
  // The one extension point 'en' does offer is an option with
  // 'type:"input"': 'en' swaps that row for the bundle's inline text input
  // ('Ele'), which fires 'option.onChange(text)' on every keystroke. That is
  // a live text field INSIDE the list, which is exactly what a filter is.
  //
  // So the layout is:
  //
  //   - a 'type:"input"' option at the TOP of the list, holding the filter
  //     text, whose onChange re-filters the entries and forces a re-render;
  //   - the filtered entries below it, each carrying its category in the
  //     description so the grouping survives the plain row renderer;
  //   - the styled header and footer composed around the list.
  //
  // The filter row is focused by default, so typing filters immediately —
  // no mode switch needed.
  //
  // The bundle's own text input ('Ele' wraps 'Zc') is what 'en' uses for
  // the input row, so the caret, cursor movement, Ctrl-A/E/U/K/W, history
  // recall and double-Esc-to-clear all come for free.
  //
  // THE NEW-ARRAY-REFERENCE RULE
  // -----------------------------
  // 'en' decides whether to re-read its options by comparing the incoming
  // array against the previous one:
  //
  //   if (t !== l && !EKi(t, l)) { reset(); }
  //
  // where 'EKi' is 'util.isDeepStrictEqual'. A mutated-in-place array is
  // deep-equal to the previous one, so the reset is SUPPRESSED and the list
  // keeps rendering the stale rows. The options array therefore has to be a
  // BRAND-NEW reference whenever the filter changes — which is exactly what
  // building it inside the component body on each render does.
  function Browser(props) {
    var onDone = props.onDone;
    var allEntries = props.entries;
    var initialFilter = props.initialFilter || "";
    var project = props.project || "";

    var s = useStateSafe(initialFilter);
    var filter = s[0];
    var setFilter = s[1];

    // The filter text is ALSO kept in a mutable ref, because 'en' fires
    // 'option.onChange' for EVERY keystroke and we need the live value
    // when the user hits Enter on a result row.
    var filterRef = useRefSafe(filter);
    filterRef.current = filter;

    // Whether the FILTER ROW currently has the keyboard focus. 'en' reports
    // the focused option through its 'onFocus' prop. The '/' handler below
    // uses this to avoid stealing a '/' that is meant to be typed into the
    // filter text.
    var filterFocused = useRefSafe(true);
    filterFocused.current = true;

    // THE '/' KEY
    // -----------
    // 'en' has no '/' binding: its complete key handling lives inside the
    // bundle's select dispatcher ('aOr'), which only knows about the arrow
    // keys, Enter, Escape, Tab and the numeric shortcuts. A '/' typed while
    // a RESULT row has the focus is therefore swallowed.
    //
    // The bundle's raw-mode stdin hook 'co' IS available at module scope and
    // is what the select dispatcher itself uses:
    //
    //   co(callback, { isActive: true })
    //
    // where the callback receives (input, key, event) and the event exposes
    // 'stopImmediatePropagation()'. So the browser registers its own
    // handler for '/' while it is on screen.
    //
    // 'en' does not expose a way to move the focus to a specific option, so
    // the handler does the next best thing: it BUMPS a counter that is part
    // of the list element's React key. React then unmounts and remounts the
    // list, and a freshly mounted 'en' starts with 'defaultValue' focused —
    // which is the filter row. The '/'-key behaviour therefore matches what
    // the documentation promises.
    var tick = useStateSafe(0);
    var focusTick = tick[0];
    var setFocusTick = tick[1];

    useEffectSafe(function () {
      var handler = function (input, key, event) {
        if (input !== "/") return;
        // A modifier means this is not the plain '/' key (Ctrl+/, Alt+/…).
        if (key && (key.ctrl || key.meta || key.alt)) return;
        // The filter row has the focus, so the '/' is a literal character
        // in the filter text. 'en' hands the keystroke to the inline text
        // input, and this handler must not steal it.
        if (filterFocused.current) return;
        if (typeof event === "object" && event && typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
        setFocusTick(function (n) { return n + 1; });
      };
      try {
        if (typeof co === "function") {
          co(handler, { isActive: true });
        }
      } catch (e) { /* the raw-mode hook is unavailable */ }
    }, []);

    // The filtered entries. Recomputed on every render (cheap: a few
    // hundred strings) so the list always matches the filter text.
    var needle = String(filter || "").trim().toLowerCase();
    var shown = [];
    for (var i = 0; i < allEntries.length; i++) {
      if (!needle || allEntries[i].text.toLowerCase().indexOf(needle) !== -1) {
        shown.push(allEntries[i]);
      }
    }

    // The styled header and footer are composed AROUND the list, because
    // 'en' renders only its rows — it has no header or footer slot.
    var header = g(D, {
      key: "pp-header",
      gap: 1,
      children: [
        g(E, { key: "a", color: "sectionLabel", bold: true, children: "  REPLAY" }),
        g(E, {
          key: "b",
          color: "subtle",
          children:
            shown.length +
            (needle ? " of " + allEntries.length : "") +
            " entries" +
            (project ? " · " + project : "")
        })
      ]
    });

    var footer = g(D, {
      key: "pp-foot",
      children: [
        g(E, {
          dimColor: true,
          children: "  ↑↓ navigate · enter replay · / filter · esc close"
        })
      ]
    });

    // The list options.
    //
    // The FIRST option is the filter field. It is a 'type:"input"' option,
    // so 'en' renders it with the bundle's inline text input and gives it
    // the keyboard focus. Its 'onChange' fires on every keystroke with the
    // typed text — that is what drives the live filtering.
    //
    // The array is rebuilt on every render, so it is ALWAYS a new
    // reference when the filter changes. See the note above.
    var opts = [];
    opts.push({
      type: "input",
      value: "puku-replay-filter",
      label: "Filter",
      placeholder: "type to filter…",
      initialValue: initialFilter,
      allowEmptySubmitToCancel: false,
      showLabelWithValue: true,
      labelValueSeparator: " ",
      onChange: function (text) {
        setFilter(text);
      }
    });

    // GROUPING
    // --------
    // The entries are grouped by DAY first, then by CATEGORY, exactly as
    // the documentation describes.
    //
    // A group heading is emitted as a DISABLED option with a plain-string
    // label. It has to be an option rather than something outside the list,
    // because 'en' renders only its own rows — there is no header slot.
    //
    // 'en' does NOT skip disabled options when the user presses ↑ or ↓, so
    // a heading can receive the focus. That is cosmetically imperfect but
    // harmless: pressing Enter on a heading does nothing (see the
    // 'onChange' handler, which ignores every value that is not a
    // 'puku-replay:' result), and the heading renders dimmed.
    var days = group(shown);

    for (var d = 0; d < days.length; d++) {
      var day = days[d];
      opts.push({
        value: "puku-replay-day:" + d,
        label: "  " + day.label,
        disabled: true
      });

      for (var ci = 0; ci < day.order.length; ci++) {
        var catKey = day.order[ci];
        var bucket = day.categories[catKey];
        var cat = CATEGORIES.find(function (c) { return c.key === catKey; });

        opts.push({
          value: "puku-replay-cat:" + d + ":" + catKey,
          label: "  " + (cat ? cat.label : catKey.toUpperCase()),
          description: String(bucket.length),
          disabled: true
        });

        for (var j = 0; j < bucket.length; j++) {
          var e = bucket[j];
          opts.push({
            value: "puku-replay:" + e.uid,
            label: e.text,
            description: hhmm(e.timestamp),
            category: e.category
            // A result row must not submit an empty filter, so it is a
            // normal (non-input) option and Enter picks it directly.
          });
        }
      }
    }

    // The list.
    //
    // 'en' is rendered even when nothing matches, so the user can CLEAR
    // the filter instead of being stuck on an empty screen. The empty
    // message is carried on a dedicated row at the top of the list.
    if (!shown.length) {
      opts.splice(1, 0, {
        value: "puku-replay-empty",
        label: "  (no matching entries — edit the filter above)",
        disabled: true
      });
    }

    var list = g(en, {
      // The key carries the focus counter, so bumping it remounts the list
      // and the filter row takes the focus again. See the '/' note above.
      key: "puku-replay-list-" + focusTick,
      options: opts,
      defaultValue: "puku-replay-filter",
      visibleOptionCount: 14,
      layout: "compact",
      inlineDescriptions: true,
      // Track which row has the focus, so the '/' handler knows whether it
      // should jump back to the filter or leave the keystroke alone.
      onFocus: function (value) {
        filterFocused.current = value === "puku-replay-filter";
      },
      onChange: function (value) {
        // The filter row submits the filter text as a NEW search — that is
        // how the user narrows down without leaving the browser.
        if (value === "puku-replay-filter") {
          var text = String(filterRef.current || "").trim();
          if (!text) {
            onDone("", { display: "skip" });
            return;
          }
          onDone("", {
            display: "skip",
            nextInput: "/replay " + text,
            submitNextInput: true
          });
          return;
        }
        // A group heading is not selectable — ignore it.
        var idx = value.indexOf("puku-replay:");
        if (idx === -1) return;
        var uid = Number(value.slice(idx + "puku-replay:".length));
        var picked = null;
        for (var k = 0; k < shown.length; k++) {
          if (shown[k].uid === uid) { picked = shown[k]; break; }
        }
        if (!picked) return;
        onDone("", {
          display: "skip",
          nextInput: picked.text,
          submitNextInput: true
        });
      },
      onCancel: function () {
        onDone("", { display: "skip" });
      }
    });

    return g(yn, {
      title: "Replay",
      subtitle:
        shown.length +
        " entries" +
        (needle ? " · filter: " + needle : "") +
        (project ? " · " + project : ""),
      color: "permission",
      hideInputGuide: true,
      onCancel: function () { onDone("", { display: "skip" }); },
      children: g(D, {
        flexDirection: "column",
        gap: 0,
        children: [header, list, footer]
      })
    });
  }

  // ---------------------------------------------------------------------
  // Command entry point
  // ---------------------------------------------------------------------
  async function call(onDone, context, argsRaw) {
    if (DISABLED) {
      onDone("Replay browser is disabled (PUKU_POWERPACK_REPLAY=off).");
      return null;
    }

    var initialFilter = String(argsRaw || "").trim();

    var entries;
    try {
      entries = await loadEntries();
    } catch (e) {
      entries = [];
    }

    // A stable identity per entry, so the selected row survives a re-render
    // caused by a change in the filter text.
    for (var i = 0; i < entries.length; i++) {
      entries[i].uid = i;
    }

    var project = "";
    try {
      if (typeof wA === "function") project = wA();
    } catch (e) {}

    // The React hooks the browser component needs are resolved INSIDE the
    // component, from the bundle's own module-scope minified symbols
    // (se = useState, Ue = useRef). See useStateSafe / useRefSafe.
    //
    // There is deliberately NO "could not resolve the React hooks" failure
    // path any more. An earlier version of this patch looked for a global
    // 'React' object, which the bundle never binds, so /replay ALWAYS
    // failed with that message. The hooks are now taken from the module
    // scope, and if even that is unavailable the browser still renders —
    // it just does not filter live.
    return g(Browser, {
      onDone: onDone,
      entries: entries,
      initialFilter: initialFilter,
      project: project
    });
  }

  return {
    type: "local-jsx",
    name: "replay",
    aliases: ["history", "hist", "repl"],
    description: "Browse your prompt history by category, with time and command",
    argumentHint: "[filter]",
    supportsNonInteractive: true,
    load: function () {
      return Promise.resolve({ call: call });
    }
  };
})();
`;

/**
 * The registry entry. The command object itself is defined by IMPL, so this
 * is just a reference to it.
 */
const REGISTRATION = 'puku_powerpack_replay_v1';

export default {
  name: NAME,
  description: 'Colourised, category-grouped replay/history browser (/replay)',
  marker: MARKER,
  required: false,

  // The anchors this patch claims, published so the patcher can detect
  // that two patches are competing for the same region.
  //
  // The IIFE anchor is shared with 10-mode-command: both inject into the
  // bundle's main IIFE body. That is safe because the two insertions are
  // INDEPENDENT — each splices its own implementation in right after the
  // anchor, so whichever applies second lands after the first. The
  // registry anchor is what actually distinguishes the two patches, so it
  // is the one published as the patch's primary `anchor`.
  anchor: REGISTRY_ANCHORS[0],
  anchors: [IIFE_ANCHOR, ...REGISTRY_ANCHORS],

  // NOTE ON ORDERING
  // ----------------
  // The replay browser registers itself in the same slash-command registry
  // as the /mode + /pp commands, and it is inserted IMMEDIATELY after
  // them. The patch therefore accepts TWO registry anchors — one for a
  // bundle that already has the /mode patch, and one for a bundle that
  // does not — so it applies correctly either way.
  //
  // There is deliberately NO `dependsOn` here. The dependency is a
  // PREFERENCE (the /replay command reads better next to /pp), not a
  // requirement, and a hard dependency would make a skipped /mode patch
  // also skip /replay — turning one missing anchor into two.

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
      const e = new Error('slash-command registry anchor is not unique');
      e.name = 'AnchorError';
      throw e;
    }

    let out = src;

    // ---- inject the implementation ----------------------------------------
    const at = out.indexOf(IIFE_ANCHOR) + IIFE_ANCHOR.length;
    out = out.slice(0, at) + '\n' + IMPL + '\n' + out.slice(at);

    // ---- register the command ----------------------------------------------
    // Insert right after the `/pp` command so `/replay` shows up next to it
    // in the slash-command list.
    out = out.replace(
      registryAnchor,
      registryAnchor.replace('U2o,', 'U2o,' + REGISTRATION + ',')
    );

    // The marker must be present for the patcher to detect "already applied".
    out = out.slice(0, at) + '/* ' + MARKER + ' */\n' + out.slice(at);

    return {
      src: out,
      notes: [
        'New `/replay` slash command (aliases: /history, /hist, /repl)',
        'Groups prompt history by category with HH:MM timestamps and right-aligned counts',
        'Colours follow the active /theme — no hardcoded RGB',
        'Enter replays an entry straight back into the prompt; `/replay <text>` filters',
        'Set PUKU_POWERPACK_REPLAY=off to disable',
      ],
    };
  },
};
