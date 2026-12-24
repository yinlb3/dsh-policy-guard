<h3><a href="README_cn.md">中文</a> | <strong>English</strong></h3>

# dsh-policy-guard

Guard tool calls with policy packs and custom hooks, with an independent desktop notification component in DeepSeek Harness.

[![DSH](https://img.shields.io/badge/DSH-plugin-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## Table of Contents

- [Install](#install)
- [Usage](#usage)
- [Configuration](#configuration)
- [Policy and event hooks](#policy-and-event-hooks)
- [Compatibility and limits](#compatibility-and-limits)
- [License](#license)
- [Milestones](#milestones)
- [Author](#author)

## Install

The plugin does not declare an `engines.dsh` range, so DSH does not disable it on version metadata alone. Startup checks required methods (`ctx.tools.guard`, `ctx.on`, `ctx.effect`, `ctx.get`) and refuses to load with an explicit error if any are missing. Interfaces and event payloads were verified against DSH `0.4.0-alpha.1`.

Install `dsh-policy-guard` from npm via DSH's plugin manager, or select this repository directory under **Plugins** → **Add plugin**. Local directory installation links the directory, so keep it in place. No build step; the single runtime dependency (`@deepseek-ai/schemastery`) is installed automatically by the package manager. With the DSH CLI:

```sh
dsh plugin --profile <profile> add ./dsh-policy-guard
```

Fully quit the DSH Desktop app before running the CLI command.

This package inserts two independently toggleable component rows (**Plugins → Guard and notifications**): **Guard** (`policy-guard`, interception, hooks, settings, and audit) and **Notifications** (`policy-guard-notify`, desktop toasts only). Turn notifications on or off with the Notifications row switch; turn the guard on or off with the Guard row switch.

Contributors run tests with dependencies installed:

```sh
npm ci
npm test
```

`npm publish` runs the full test suite automatically via `prepublishOnly`. Release notes are in [CHANGELOG.md](CHANGELOG.md).

## Usage

Before each tool call, the plugin checks configuration validity, built-in packs, and matching policy hooks in order, then allows, asks, or denies. Built-in denials are also re-checked in a monotonic `tools.guard` so another listener cannot silently bypass them.

Default `mode` is `deny` (hard block with an `ACTION:` hint). With `mode: auto`, a built-in hit asks for approval when the session approval policy is `ask`, and denies otherwise. Configuration errors and the maintenance gate stay hard denials in both modes.

For common switches, open **Plugins → Guard and notifications → Settings** on the bundle detail page and click **Save**. For advanced fields (such as hooks), override the guard row `policy-guard` in the active profile's `cordis.patch.yml`:

```yaml
- id: policy-guard
  config:
    mode: deny
    allowPackagePublish: false
    hooks:
      - id: project-policy
        command: ['node', '<absolute-path-to-policy.mjs>']
        matcher: '^(pwsh|bash)$'
```

Store policy scripts in a protected location such as `~/.dsh/dsh-policy-guard/scripts/` and pass an absolute path; a missing script fails closed.

| Pack id | What it catches |
|---|---|
| `hard-delete` | Deletion commands (`rm`, `del`, `Remove-Item`, etc.), `find -delete`, `apply_patch` Delete File. Requires the bundled recycle-bin helper. |
| `destructive-git` | `git reset --hard`, `git clean`, forced checkout/restore, branch/tag deletion, `filter-branch`/`filter-repo`, and similar destructive Git operations. |
| `upload-or-publish` | `git push`, `scp`/`sftp`/`ftp`/`rclone`, upload HTTP methods (`curl`/`wget`/web cmdlets), `npm`/`yarn`/`pnpm` publish (including `npm.cmd`), `docker push`, UNC copies. |
| `package-environment` | `conda`, `pip`, and `uv` environment changes or installs; read-only listings are allowed. |
| `listener-or-backdoor` | HTTP servers, netcat/`socat` listeners, SSH port forwarding, tunnels, hidden/encoded PowerShell, `Invoke-Expression`/`iex`. |
| `system-damage` | Disk formatting, shutdown/reboot, `taskkill`, `bcdedit`, registry/service writes, shadow-copy or log clearing, account changes. |
| `mcp-non-readonly` | `mcp__<server>__<tool>` calls that are not matched as read-only. |
| `scheduled-task` | Mutating DSH `schedule_*` calls and `CronCreate`/`CronDelete`-style tools. |
| `blocked-tool` | Tool calls listed in `blockedTools` (by default the `skill` tool is blocked). |
| `path-boundary` | Writes outside the session workspace and configured writable roots. |
| `protected-asset` | Writes to DSH, agent-client, instruction, Git-hook, and guard-policy paths (configurable via `protectedPaths`). |
| `maintenance-gate` | Creating or modifying a maintenance gate file; always enforced. |

Detailed matching rules, read-only prefixes, and the recycle helpers are in [docs/reference.md](docs/reference.md#built-in-pack-details).

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `mode` | `deny` | `deny` blocks built-in hits; `auto` asks when approval policy is `ask`. |
| `disabledPacks` | `[]` | Pack ids to skip (`all` skips all except `maintenance-gate`). |
| `hooks` | `[]` | Inline user hook definitions. |
| `blockedTools` | `['skill']` | Tool names denied by the `blocked-tool` pack (`[]` allows all). |
| `hooksDir` | `$DSH_HOME/dsh-policy-guard/hooks` | Hot-reloaded hook manifest directory, or `false`. |
| `allowPackagePublish` | `false` | Allow `npm`/`pnpm`/`yarn publish` while other `upload-or-publish` rules still apply. |
| `protectedPaths` / `additionalProtectedPaths` | built-in list / `[]` | Replace / extend protected path patterns. |
| `allowedWriteRoots` | `[]` | Extra writable roots; protected patterns still win. |
| `allowTemp` | `true` | Allow writes under the platform temporary directory. |
| `gates` | `[]` | Extra maintenance gate files (`$DSH_HOME/MAINTENANCE` is always active). |
| `mcpReadOnlyPrefixes` / `mcpAllowedTools` | read-only list / `[]` | MCP read-only prefixes / explicit allow patterns. |
| `scheduleReadOnlyTools` | `['schedule_list', 'schedule_view']` | Schedule tools that stay read-only. |
| `logPath` / `logAllowed` | `$DSH_HOME/dsh-policy-guard/audit.jsonl` / `false` | Audit file (or `false`) / also log allowed calls. |

The common switches (`mode`, the `blockedTools` skill entry, `allowPackagePublish`, and the pack toggles) apply immediately after **Save** without restarting the guard. Desktop notifications belong to the separate **Notifications** row and are toggled by that row's switch (its `enabled` config also accepts `false`).

Any invalid field (including malformed files in `hooksDir`) blocks tool calls with `DSH_POLICY_GUARD_CONFIG` until fixed or bypassed via a maintenance gate. Audit log fields, protected patterns, path rules, notifications, and maintenance gate details: [docs/reference.md](docs/reference.md).

## Policy and event hooks

Hooks run local scripts and return a JSON decision on stdout. Policy hooks (`pre-tool`) can tighten decisions (allow/ask/deny); observer hooks (`agent-status`, `approval-request`, `user-questions-request`, `agent-created`, `agent-disposed`) only run side effects and never block.

Full stdin/stdout JSON schemas, exit-code semantics, event payloads, and the hot-reloaded hook directory format are documented in [docs/reference.md](docs/reference.md#custom-policy-hooks). A runnable example is in `examples/policy.mjs`.

## Compatibility and limits

- A tripwire, not a sandbox: DSH's file sandbox, permission presets, approvals, and the OS remain authoritative. If the plugin is disabled, unloaded, or fails to load, none of its checks run.
- Command matching is heuristic and path checks are lexical; obfuscation, symlinks, and unexpected write-capable tools can fall outside coverage.
- Uses DSH internal events and tool names (`tools/pre-execute`, `approval/request`, `pwsh`, `write`, `edit`, `apply_patch`, etc.), verified on DSH `0.4.0-alpha.1`. The startup check verifies method presence only: if a future DSH release renames an event or changes its payload, re-check and update before relying on the guard.
- Hooks are trusted local code with Host privileges and inherit the Host environment.

## License

MIT. See [LICENSE](LICENSE).

## Milestones

| Status | Milestone |
|---|---|
| Completed | v0.4.0: version-independent loading without `engines.dsh`, independent Guard and Notifications rows, live settings panel with recent denials, startup interface check, `skill` block, and normalized package metadata |
| Completed | v0.3.0: user event hooks, hot-reloaded hook directory, optional Windows notifications, and event-hook audit records |
| Completed | v0.2.0: built-in packs, MCP and schedule restrictions, path and asset protection, custom policy hooks, maintenance gate, fail-closed handling, and audit log |
| In Progress | None |
| Todo | None |

## Author

- **Author**: yinlb (yinlb3@foxmail.com)

**Last Updated**: 2026-12-24

<h3><a href="README_cn.md">中文</a> | <strong>English</strong></h3>
