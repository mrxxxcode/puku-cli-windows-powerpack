/**
 * Patch: make puku-cli's Bash tool ACTUALLY sandboxed on Windows.
 *
 * BACKGROUND
 * ----------
 * puku-cli v1.8.70 on Windows has five independent defects that together
 * make the Bash tool's sandbox non-functional. The tool falls back to an
 * UNSANDBOXED shell, or fails outright with a confusing error.
 *
 * IMPORTANT DISCOVERY
 * -------------------
 * puku-cli's bundle INLINES the entire sandbox runtime. The jail module
 * (including `computeWindowsFsAccessSet`, the ACL helpers and the puku-win
 * spawner) is compiled INTO `dist/cli.mjs` — the live code path. The
 * `@puku-ai/sandbox-runtime` package under `node_modules` is a SECOND,
 * separate copy that puku-cli's inlined bundle does NOT call.
 *
 * That means: patching the runtime package alone changes nothing about
 * what puku-cli executes. Every fix below targets the INLINED copy in
 * `cli.mjs`. (The standalone package is patched too, by
 * `patches/patch-all.js` in the sibling repo, for consumers that use the
 * runtime directly.)
 *
 * THE FIVE DEFECTS
 * ----------------
 *
 * P1 — `windows.srtWin.path` never reaches the runtime.
 *      The runtime-config builder's return object ends `ripgrep:m}}` — the
 *      `windows` key is simply absent, so the puku-win.exe location is
 *      dropped and `PukuJail.initialize()` throws
 *      "no puku-win path configured; set windows.srtWin.path".
 *
 * P2 — The Bash tool calls `wrapWithSandbox()`, which THROWS on Windows by
 *      design:
 *
 *          "wrapWithSandbox() returns a shell string and is not supported
 *           on Windows. Use PukuJail.wrapWithSandboxArgv() and spawn the
 *           result with {shell: false}."
 *
 *      The runtime exposes `wrapWithSandboxArgv` (returns `{argv, env}`,
 *      requires `{shell:false}` so the command bytes never touch the HOST
 *      shell) but puku-cli's own facade never wires it up.
 *
 * P3 — The sandbox scratch dir is built with `path.posix.join` over "/tmp",
 *      yielding "/tmp/puku/cwd-<id>" — a POSIX path that does not exist on
 *      Windows. The sandboxed shell starts in a non-existent cwd and exits
 *      1 after printing its output.
 *
 * P4 — The four ACL operations (`acl stamp|restore|grant|revoke`) each
 *      carry an inline `{timeoutMs:60000}`. Granting an inheritable
 *      `(OI)(CI)` ACE on a large tree (the user's home directory, which
 *      puku-cli's sandbox config puts in `allowWrite`) takes ~74s, so
 *      puku-win is SIGTERM'd mid-flight — leaving a half-applied ACL set,
 *      a hung state-DB lock, and a heap OOM in the broker.
 *
 * P5 — The `puku-win.exe` image must be readable AND executable by the
 *      `puku-sandbox` account, because the broker re-launches ITSELF as
 *      the runner under `CreateProcessWithLogonW`. The exe lives under
 *      node_modules, which is in NO grant set — so the two-hop launch fails
 *      with `ERROR_DIRECTORY` (0x8007010B). Adding the exe's directory to
 *      the runtime's own session-scoped, refcounted `acl grant` read-set
 *      fixes it durably (the ACE is created and revoked WITH the session,
 *      instead of being a manual one-off that puku-win's orphan-ACE
 *      pruning can delete).
 *
 * SAFETY
 * ------
 * Every replacement is anchored on an exact literal substring that must
 * occur EXACTLY ONCE; a miss throws `AnchorError`, which the patcher
 * reports as a loud SKIP — never a write. The patcher runs `node --check`
 * on the result before writing it.
 *
 * Each individual sub-patch is independent: if one anchor moves in a
 * future puku-cli release, the others still apply, and the failure is
 * visible in `puku-powerpack patch` output rather than silently
 * corrupting the bundle.
 */

const NAME = 'windows-sandbox';
const MARKER = 'puku_powerpack_windows_sandbox_v1';

/**
 * The sub-patches, applied in order.
 *
 * Each entry is `{ id, anchor, repl }`. `repl` may be a function of the
 * matched text when the replacement needs to preserve part of it.
 */
const SUB_PATCHES = [
  // ── P1: forward `sandbox.windows` into the runtime config ─────────────
  {
    id: 'P1-forward-sandbox-windows',
    anchor: 'ripgrep:m}}',
    repl: 'ripgrep:m,windows:e.sandbox?.windows}}',
  },

  // ── P2: route the Bash tool through wrapWithSandboxArgv on Windows ───
  //
  // Before:
  //   let y=A.shellPath,S=a&&n==="powershell",T=S?"/bin/sh":y;
  //   if(a){h=await Qn.wrapWithSandbox(h,T,void 0,t);
  //
  // After:
  //   let y=A.shellPath,S=a&&n==="powershell",T=S?"/bin/sh":y;
  //   let w=null;if(a){
  //   if(dn()==="windows"){w=await dp.wrapWithSandboxArgv(h,T,void 0,t,_,void 0);}
  //   else{h=await Qn.wrapWithSandbox(h,T,void 0,t);}
  //
  // `dp` is the inlined sandbox-runtime namespace, `dn()` is
  // `process.platform === "windows"`, `Qn` is puku-cli's own facade.
  {
    id: 'P2-wrapWithSandboxArgv',
    anchor:
      'let y=A.shellPath,S=a&&n==="powershell",T=S?"/bin/sh":y;if(a){' +
      'h=await Qn.wrapWithSandbox(h,T,void 0,t);',
    repl:
      'let y=A.shellPath,S=a&&n==="powershell",T=S?"/bin/sh":y;let w=null;if(a){' +
      'if(dn()==="windows"){w=await dp.wrapWithSandboxArgv(h,T,void 0,t,_,void 0);}' +
      'else{h=await Qn.wrapWithSandbox(h,T,void 0,t);}',
  },

  // ── P2b: spawn the argv with {shell:false} ───────────────────────────
  //
  // THE SECURITY BOUNDARY. With `shell:false` the command bytes never
  // touch the HOST shell; the inner `cmd.exe /c` runs INSIDE the sandbox.
  // The original spawn call is replaced wholesale so the two branches
  // cannot drift.
  {
    id: 'P2b-spawn-shell-false',
    anchor:
      'let B=bra(b,x,{env:{...yN(),SHELL:n==="bash"?y:void 0,GIT_EDITOR:"true",PUKU_CLI:"1",' +
      '...R,...process.env.USER_TYPE==="ant"?{PUKU_CLI_SESSION_ID:Et()}:{}},' +
      'cwd:_,stdio:P?["pipe","pipe","pipe"]:["pipe",O?.fd,O?.fd],detached:A.detached,windowsHide:!0})',
    repl:
      'let B=w' +
      '?bra(w.argv[0],w.argv.slice(1),{shell:false,env:{...w.env},' +
      'cwd:_,stdio:P?["pipe","pipe","pipe"]:["pipe",O?.fd,O?.fd],detached:A.detached,windowsHide:!0})' +
      ':bra(b,x,{env:{...yN(),SHELL:n==="bash"?y:void 0,GIT_EDITOR:"true",PUKU_CLI:"1",' +
      '...R,...process.env.USER_TYPE==="ant"?{PUKU_CLI_SESSION_ID:Et()}:{}},' +
      'cwd:_,stdio:P?["pipe","pipe","pipe"]:["pipe",O?.fd,O?.fd],detached:A.detached,windowsHide:!0})',
  },

  // ── P3: the sandbox scratch dir must be a native Windows path ────────
  //
  // Before: `p=kra(process.env.PUKU_CODE_TMPDIR||"/tmp",NQt())`
  //   `kra` = path.posix.join, `NQt()` = "puku"
  // After:  `p=dn()==="windows"?pra(dra(),NQt()):kra(...)`
  //   `pra` = path.join (native), `dra` = os.tmpdir
  {
    id: 'P3-sandboxTmpDir-native',
    anchor: 'p=kra(process.env.PUKU_CODE_TMPDIR||"/tmp",NQt())',
    repl: 'p=dn()==="windows"?pra(dra(),NQt()):kra(process.env.PUKU_CODE_TMPDIR||"/tmp",NQt())',
  },

  // ── P3b: and so must the per-command cwd marker ─────────────────────
  {
    id: 'P3b-sandboxCwdMarker-native',
    anchor:
      'A=i.useSandbox?bXe(i.sandboxTmpDir,`cwd-${i.id}`):bXe(u,`claude-${i.id}-cwd`),' +
      'd=i.useSandbox?bXe(i.sandboxTmpDir,`cwd-${i.id}`):pra(l,`claude-${i.id}-cwd`)',
    repl:
      'A=i.useSandbox?(dn()==="windows"?pra(i.sandboxTmpDir,`cwd-${i.id}`):bXe(i.sandboxTmpDir,`cwd-${i.id}`))' +
      ':bXe(u,`claude-${i.id}-cwd`),' +
      'd=i.useSandbox?(dn()==="windows"?pra(i.sandboxTmpDir,`cwd-${i.id}`):bXe(i.sandboxTmpDir,`cwd-${i.id}`))' +
      ':pra(l,`claude-${i.id}-cwd`)',
  },

  // ── P4: raise the four ACL operation timeouts to 600s ────────────────
  //
  // Each anchor is the FULL call site, so it is unique. The unrelated
  // `timeoutMs:60000` sites in the bundle (`user trust-ca`, the
  // keybinding toast, the settings toast) have different surrounding
  // text and are NOT matched.
  {
    id: 'P4-acl-stamp-timeout',
    anchor:
      '["acl","stamp","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid],' +
      '{timeoutMs:60000,stdin:n,srtWin:e.srtWin}',
    repl:
      '["acl","stamp","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid],' +
      '{timeoutMs:600000,stdin:n,srtWin:e.srtWin}',
  },
  {
    id: 'P4b-acl-restore-timeout',
    anchor:
      '["acl","restore","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid,"--json"],' +
      '{timeoutMs:60000,srtWin:e.srtWin}',
    repl:
      '["acl","restore","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid,"--json"],' +
      '{timeoutMs:600000,srtWin:e.srtWin}',
  },
  {
    id: 'P4c-acl-grant-timeout',
    anchor:
      '["acl","grant","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid],' +
      '{timeoutMs:60000,stdin:n,srtWin:e.srtWin}',
    repl:
      '["acl","grant","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid],' +
      '{timeoutMs:600000,stdin:n,srtWin:e.srtWin}',
  },
  {
    id: 'P4d-acl-revoke-timeout',
    anchor:
      '["acl","revoke","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid,"--json"],' +
      '{timeoutMs:60000,srtWin:e.srtWin}',
    repl:
      '["acl","revoke","--holder-pid",`${t}`,"--sandbox-user-sid",e.sandboxUserSid,"--json"],' +
      '{timeoutMs:600000,srtWin:e.srtWin}',
  },

  // ── P5: grant the sandbox account execute+read on puku-win.exe ───────
  //
  // In the inlined runtime the config builder is `b1i(e)` (the minified
  // `computeWindowsFsAccessSet`), `Zf` is the MITM CA, `a1i` is
  // `path.dirname`, and `i` is the resolved `srtWin` descriptor
  // (`{exe, prependArgs}`).
  {
    id: 'P5-grant-puku-win-exe-dir',
    anchor: 'if(Zf)l.grantRead.push(a1i(Zf.trustBundlePath));',
    repl:
      'if(Zf)l.grantRead.push(a1i(Zf.trustBundlePath));' +
      'if(i&&i.exe)l.grantRead.push(a1i(i.exe));',
  },
];

export default {
  name: NAME,
  description: 'Make the Bash tool actually sandboxed on Windows (argv wrap, native paths, ACL timeouts, exe grant)',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture carrying the exact
  // anchor bytes — a hand-written fixture drifts the moment an anchor
  // changes, and the failure then looks like "the patch is broken".
  anchor: SUB_PATCHES[0].anchor,
  subPatches: SUB_PATCHES,

  apply(src) {
    if (src.includes(MARKER)) return null;

    let out = src;
    const notes = [];

    for (const sp of SUB_PATCHES) {
      const n = out.split(sp.anchor).length - 1;
      if (n === 0) {
        // Already satisfied by an equivalent earlier patch (e.g. the
        // standalone patcher already applied it) — treat as done rather
        // than as a failure. The marker check above already handles the
        // fully-patched case; this handles the partially-patched case
        // where the marker was stripped but the code survived.
        if (out.includes(sp.repl)) {
          notes.push(`${sp.id}: already present`);
          continue;
        }
        const e = new Error(
          `sub-patch ${sp.id}: anchor appears 0 times (expected exactly 1). ` +
            `The CLI was probably upgraded and the minified code moved.`
        );
        e.name = 'AnchorError';
        throw e;
      }
      if (n > 1) {
        const e = new Error(
          `sub-patch ${sp.id}: anchor appears ${n} times (expected exactly 1)`
        );
        e.name = 'AnchorError';
        throw e;
      }
      out = out.replace(sp.anchor, sp.repl);
      notes.push(`${sp.id}: applied`);
    }

    // Append the marker OUTSIDE any template literal so the patcher can
    // detect it. The marker is a comment, so it is inert at runtime.
    out += `\n/*${MARKER}*/\n`;

    return { src: out, notes };
  },
};
