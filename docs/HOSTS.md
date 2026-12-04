# 🖥️ Hosts

A remote-host manager for the servers you actually work with: a managed
table, an SSH-config reader, remote command execution, file transfer, and
a reachability dashboard.

---

## Table of contents

- [Where hosts come from](#where-hosts-come-from)
- [The managed table](#the-managed-table)
- [The commands](#the-commands)
- [Running a remote command](#running-a-remote-command)
- [Transferring files](#transferring-files)
- [The host dashboard](#the-host-dashboard)
- [The destructive-command guard](#the-destructive-command-guard)
- [Safety properties](#safety-properties)

---

## Where hosts come from

Two sources, merged:

1. **The managed table** — `~/.puku-cli/hosts.json`. Yours to edit.
2. **`~/.ssh/config`** — every `Host` alias, read directly.

A name in both places resolves to the **managed** entry, so you can
override an SSH-config alias without editing the SSH config.

```powershell
puku-hosts list
```

```
Hosts (3)

  prod             deploy@10.0.0.5:2222  managed [prod,eu-west]
  staging          deploy@10.0.0.6       managed
  bastion          bastion.example      ssh-config
```

Each row is the **name**, the **target** (`user@address:port`), the
**source** (`managed` or `ssh-config`) and any **tags**. The port is
only shown when it is not 22.

`SOURCE` tells you which table a row came from — `managed` or
`ssh-config`.

### What is read from `~/.ssh/config`

| Directive | Meaning |
|---|---|
| `Host` | the alias |
| `HostName` | the address to dial |
| `User` | the login user |
| `Port` | the port (default 22) |
| `IdentityFile` | the private key |
| `ProxyJump` | the bastion to go through |

`Host` blocks that list several patterns (`Host alpha beta`) are
expanded. **Negated** patterns (`Host !alpha`) are skipped — they are
exclusions, and resolving them correctly needs the full
first-match-wins rule set.

---

## The managed table

```json
{
  "name": "prod",
  "host": "10.0.0.5",
  "user": "deploy",
  "port": 2222,
  "identityFile": "~/.ssh/id_ed25519",
  "tags": ["prod", "eu-west"]
}
```

Add a host:

```powershell
puku-hosts add prod 10.0.0.5 user=deploy port=2222 identityFile=~/.ssh/id_ed25519 tags=prod,eu-west
```

| Argument | Meaning |
|---|---|
| `<name>` | the alias you type |
| `<address>` | the IP or hostname to dial |
| `user=` | the login user |
| `port=` | the port |
| `identityFile=` | the private key |
| `tags=` | a comma-separated list |

```powershell
puku-hosts show prod       # one host, in detail
puku-hosts rm prod         # remove it
```

`add` on an existing name **updates** the entry rather than failing, and
leaves the fields you did not mention alone.

---

## The commands

| Command | What it does |
|---|---|
| `puku-hosts list` | every known host |
| `puku-hosts add <name> <addr> [k=v …]` | add or update a managed host |
| `puku-hosts show <name>` | one host, in detail |
| `puku-hosts rm <name>` | remove a managed host |
| `puku-hosts exec <name> -- <cmd>` | run a command over SSH |
| `puku-hosts put <name> <local> <remote>` | upload a file |
| `puku-hosts get <name> <remote> <local>` | download a file |
| `puku-hosts status` | the reachability dashboard |

Every command takes `--json` for machine-readable output, and the ones
that act remotely take `--dry-run` to print the command instead of
running it.

---

## Running a remote command

```powershell
puku-hosts exec prod -- systemctl status nginx
```

The `--` separator is required: everything after it is handed to the
remote shell verbatim, so the remote command may contain its own flags.

```powershell
puku-hosts exec prod -- "ls -la /var/www && df -h"
```

The output is the remote command's stdout, so it pipes:

```powershell
puku-hosts exec prod -- "cat /var/log/nginx/error.log" | Select-String "timeout"
```

`--dry-run` prints the exact `ssh` invocation without connecting. Put it
**before** the `--` separator — everything after `--` belongs to the
remote shell:

```powershell
puku-hosts exec --dry-run prod -- "rm -rf /"
```

---

## Transferring files

```powershell
puku-hosts put prod .\local.txt /var/tmp/remote.txt   # upload
puku-hosts get prod /var/tmp/remote.txt .\local.txt    # download
```

Both go through `scp`, with the host's user, port, identity file and
proxy jump applied. `put` refuses to run if the local file does not
exist — there is no point sending it.

`puku-hosts scp` is an alias for `put`.

---

## The host dashboard

```powershell
puku-hosts status
```

```
Host status

  prod             deploy@10.0.0.5  up 12ms
  staging          deploy@10.0.0.6:2222  down -
  bastion          bastion.example  up 34ms
```

Each host is probed with a **TCP connect** — no SSH handshake, no
authentication, no command execution. A host that is up but rejects your
key still shows as reachable, which is the honest answer to "is the
machine on?".

The round-trip time is the latency of the TCP handshake, not of a
command. When a host is down the reason is shown instead (`refused`,
`timeout`, `ENOTFOUND`).

---

## The destructive-command guard

`exec` refuses dangerous commands **locally**, before anything is sent
over the wire. The deny list is the same one the `pre-bash-guard.sh` hook
uses, extended for the remote case:

```
rm -rf …            mkfs…            dd of=/dev/…
shutdown             reboot            halt            poweroff
init 0               chmod -R 777 /   chown -R … /
:(){ :|:& };:       curl … | sh      wget … | sh
history -c           iptables -F      format C:
```

```powershell
puku-hosts exec prod -- "rm -rf /"
```

```
error: refused — the command matches a destructive pattern:
       /\brm\s+(-[a-z]*\s+)*-[a-z]*r[a-z]*f/i
```

**Nothing is sent.** The check happens in the local process, so a
blocked command never reaches the wire and cannot be observed on the
remote host's logs.

The guard is a safety net, not a policy engine. It matches the *shape* of
a dangerous command; it does not understand what your command does. A
cleverly-worded destructive command can still get through.

---

## Safety properties

These are enforced in the code and covered by the test suite:

| Property | How |
|---|---|
| Never hangs on a password prompt | `BatchMode=yes` is always passed |
| Never allocates a TTY | no `-t` / `-tt` flag |
| A blocked command never leaves the machine | the check runs before `ssh` is spawned |
| The SSH config is never modified | it is read-only |
| Dry runs never connect | `--dry-run` returns before spawning |

`BatchMode=yes` is the important one: without it, `ssh` would prompt for
a password on a host that is not set up for key auth, and an automated
run would hang forever instead of failing.

Full detail: [`FEATURES.md`](FEATURES.md#hosts).
