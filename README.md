<p align="center" style="font-size: 24px; border: none;">
  <a href="README_cn.md">中文</a> | <strong>English</strong>
</p>

# dsh-policy-guard

Guard tool calls and run user event hooks in DeepSeek Harness, with policy packs, path rules, and audit logs.

[![DSH 0.3.x](https://img.shields.io/badge/DSH-0.3.x-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## Table of Contents

- [Install](#install)
- [Usage](#usage)
- [Built-in packs](#built-in-packs)
- [Custom policy hooks](#custom-policy-hooks)
- [Event hooks and hook directory](#event-hooks-and-hook-directory)
- [Notifications](#notifications)
- [Path and asset protection](#path-and-asset-protection)
- [Maintenance gate](#maintenance-gate)
- [Audit logging](#audit-logging)
- [Configuration](#configuration)
- [Compatibility and limits](#compatibility-and-limits)
- [Contributing](#contributing)
- [License](#license)
- [Milestones](#milestones)
- [Author](#author)

## Install

Requires DSH 0.3.x. The supported range is declared in `engines.dsh`; the plugin was verified against DSH 0.3.0-rc.2.

Clone or download this repository. In DSH, open **Plugins**, choose **Add plugin**, and select the repository directory. Local installation links the directory, so keep it in place. The plugin has no dependencies and no build step.

With the DSH CLI installed, the checkout can also be installed from the directory that contains it:

```sh
dsh plugin --profile <profile> add ./dsh-policy-guard
```

Use your active profile name in place of `<profile>`; for the Desktop app, fully quit DSH before running the command. Contributors can run `node --test` to execute the test suite.

## Usage

The plugin registers a `tools/pre-execute` policy, a monotonic `tools.guard`, and listeners for DSH agent, approval, user-question, and agent lifecycle events. The guard re-checks built-in denials if another listener short-circuits the pre-execute waterfall. Every tool call is evaluated before dispatch:

1. The maintenance gate is checked.
2. Configuration errors, including malformed hook files, are checked.
3. The built-in packs inspect the tool call.
4. Matching policy hooks run, unless the built-in policy already denied the call.
5. A built-in denial is returned, an approval is requested, or the call proceeds.

Observer listeners power event hooks and optional notifications. They never decide tool calls, approvals, or answers.

The default `mode` is `deny`: a matching built-in rule blocks the call and returns an `ACTION:` line that tells the model to choose a permitted alternative. With `mode: auto`, a built-in hit asks for approval in a session whose approval policy is `ask`, and is denied otherwise. The maintenance-gate file denial and configuration errors remain hard denials in both modes.

Version 0.2.0 changed the default from `auto` to `deny`. Set `mode: auto` if approval prompts should be used for built-in hits.

Version 0.3.0 adds user event hooks, the hot-reloaded hook directory, and optional Windows notifications.

Configure the row in the active DSH profile's `cordis.patch.yml`:

```yaml
- id: dsh-policy-guard
  name: dsh-policy-guard
  config:
    notifications: true
    hooks:
      - id: project-policy
        command: ['node', '<absolute-path-to-policy.mjs>']
        matcher: '^(pwsh|bash)$'
        timeoutMs: 10000
    gates: ['~/.claude/MAINTENANCE']
    logPath: '~/.dsh/dsh-policy-guard/audit.jsonl'
```

Omitted fields use the defaults in [Configuration](#configuration). Store policy scripts in a protected location such as `~/.dsh/dsh-policy-guard/scripts/` and pass an absolute path, because the hook row is profile-wide and a missing executable fails closed. Create the script manually (or while the maintenance gate is open).

## Built-in packs

| Pack id | What it catches |
|---|---|
| `hard-delete` | Deletion commands such as `rm`, `del`, `erase`, `rd`, `rmdir`, `unlink`, `shred`, `Remove-Item`, and `Clear-Content`; `find ... -delete`; `truncate -s 0`; `mv ... /dev/null`; and `apply_patch` Delete File operations. |
| `destructive-git` | `git reset --hard`, `git clean`, `git checkout --` / `.` / `-f`, `git restore`, `git branch -D`, `git filter-branch` / `filter-repo`, pruned `git gc`, `git reflog expire`, `git stash drop` / `clear`, `git tag -d`, and `git update-ref -d`. Git global options such as `-C` and `-c` are handled. |
| `upload-or-publish` | `git push`, `scp`/`sftp`/`ftp`/`rclone`/`azcopy`, `curl` uploads and data methods, `wget` POST inputs, package publishes, `docker push`, `gh` release uploads, `certutil -urlcache`, `bitsadmin /transfer`, POST/PUT/PATCH/DELETE web cmdlets, download-and-execute cmdlets, and copy/move to a UNC path. |
| `package-environment` | `conda`, `pip`, and `uv` environment changes, including `python -m pip` installations. Common read-only queries such as `pip list`, `conda list`, `conda env list`, `uv pip list`, and `uv tree` are allowed. |
| `listener-or-backdoor` | Python and PHP HTTP servers, netcat listeners and `-e` sessions, `socat` listeners, SSH `-L`/`-R`/`-D` forwarding, tunnel commands, encoded or hidden PowerShell launches, and `Invoke-Expression` / `iex`. |
| `system-damage` | Disk formatting and partitioning tools, shutdown and reboot commands, `taskkill`, `bcdedit`, `mkfs`, `dd of=/dev/...`, `wipefs`, `cipher /w`, registry and scheduled-task writes, service creation/control, shadow-copy deletion, event-log clearing, BitLocker changes, systemd power-state changes, `crontab -r`, and account changes. |
| `mcp-non-readonly` | Any `mcp__<server>__<tool>` call whose tool name is not read-only. |
| `scheduled-task` | DSH `schedule_*` tools that mutate tasks, and `CronCreate`/`CronDelete`-style task tools. |
| `path-boundary` | Writes outside the session workspace and the configured writable roots. |
| `protected-asset` | Writes to paths matching `protectedPaths` and `additionalProtectedPaths`, including the default DSH, agent-client, instruction, Git-hook, and guard-policy paths. |
| `maintenance-gate` | Creating or changing a maintenance gate file. This check is always enforced and is not disabled by `disabledPacks`. |

Hard deletion must move files to the recycle bin. The denial includes the helper path and a usable invocation. The bundle ships:

- `bin/recycle.ps1` on Windows: `& "<plugin-dir>\\bin\\recycle.ps1" -Paths <path> [<path> ...]`
- `bin/recycle.sh` on Unix-like systems: `bash "<plugin-dir>/bin/recycle.sh" <path> [<path> ...]`

The Windows helper uses `Microsoft.VisualBasic.FileIO.FileSystem` with `SendToRecycleBin`. The POSIX helper uses `gio trash` or `trash-put` when available.

MCP tools are matched as `mcp__<server>__<tool>`. The default read-only prefixes are `get`, `list`, `search`, `read`, `fetch`, `query`, `describe`, `check`, `find`, and `status`; the prefix must be a complete token, so `get_issue` and `getIssue` qualify while `listen` does not. `mcp__<server>__load_tools` is always allowed. Add explicit exceptions with `mcpAllowedTools` wildcard patterns.

DSH's `schedule_list` and `schedule_view` are read-only; other `schedule_*` calls are restricted. The read-only set is configurable.

## Custom policy hooks

Policy hooks run user scripts before tool dispatch. A hook can allow, ask, or deny, but it can only tighten the built-in decision: it cannot turn a built-in deny into an allow, and it cannot remove an approval required by `mode: auto`.

Policy hooks use the `pre-tool` event. Hooks for observer events are described in [Event hooks and hook directory](#event-hooks-and-hook-directory).

```yaml
hooks:
  - id: project-policy
    command: ['node', '<absolute-path-to-policy.mjs>']
    matcher: '^(pwsh|bash)$'
    timeoutMs: 10000
    env:
      PROJECT_POLICY_MODE: strict
  - id: shell-wrapper
    command: 'python -m my_policy --from-hook'
    matcher: '^(pwsh|bash)$'
```

An array `command` spawns directly. A string `command` runs through the platform shell. The `matcher` is a JavaScript regular expression matched against the DSH tool name; omit it to run the hook for every tool. `timeoutMs` defaults to 10000 and may be at most 600000. Policy hooks accept `event` too; `pre-tool` is the default and can also be written `PreToolUse`.

Each hook receives one JSON object on stdin:

```json
{
  "hook_event_name": "PreToolUse",
  "tool_name": "pwsh",
  "tool_input": { "command": "git status" },
  "cwd": "D:\\work\\project",
  "session_id": "session-id",
  "call_id": "call-id",
  "guard": {
    "version": 1,
    "project_root": "D:\\work\\project",
    "builtin_action": "allow"
  }
}
```

Fields without a value are omitted. `builtin_action` is `allow` or `ask`; when a pack matched, `builtin_pack` and `builtin_summary` describe it. A built-in `deny` does not invoke hooks. The top-level names follow Claude Code's PreToolUse input, so existing command-guard scripts that read `tool_name`, `tool_input`, and `cwd` can be reused. DSH tool names differ from Claude Code's (for example, `pwsh` and `bash` instead of `Bash`), so choose the matcher accordingly.

The expected stdout is one JSON decision:

```json
{
  "decision": "deny",
  "reason": "This command needs a user-owned pipeline step.",
  "displayReason": {
    "en": "Project policy blocks this command.",
    "zh": "项目策略禁止此命令。"
  },
  "code": "PROJECT_POLICY"
}
```

Accepted `decision` values are `allow` (also `approve`/`approved`), `deny` (also `block`/`blocked`), and `ask`. `displayReason` supports `en` and `zh` and is used for approval prompts. Claude-style output under `hookSpecificOutput.permissionDecision` is also accepted, as are the `permissionDecisionReason` and `reason` fields. `code` must contain only letters, digits, dot, underscore, or dash.

Hook exit semantics:

| Exit or output | Result |
|---|---|
| Exit 0, empty stdout | Allow |
| Exit 0, valid JSON decision | Use that decision |
| Exit 2 | Deny; stderr is the reason |
| Other non-zero exit, signal, timeout, spawn failure, or oversized output | Fail closed: deny with `DSH_POLICY_GUARD_HOOK_FAILED` |
| Exit 0, invalid JSON or an invalid decision | Fail closed: deny with `DSH_POLICY_GUARD_HOOK_FAILED` |

Do not print logs to stdout; write them to stderr or a file. Stdout is reserved for the decision object. Hooks run with the Host user's privileges in the session workspace and inherit the Host environment, plus `env`, `DSH_POLICY_GUARD_EVENT`, and `DSH_POLICY_GUARD_HOOK_ID`. For policy hooks `DSH_POLICY_GUARD_EVENT` is `PreToolUse`. A hook that writes nothing and does not read stdin is still valid.

A runnable example is in `examples/policy.mjs`. Copy it to a protected location that exists for every session, such as `~/.dsh/dsh-policy-guard/scripts/policy.mjs`, and register its absolute path as shown above.

## Event hooks and hook directory

Hooks can also subscribe to DSH events beyond the tool-call decision. Observer hooks cannot allow, ask, or deny; their stdout is ignored, and failures are logged without blocking the event. They are intended for notifications, diagnostics, and other side effects.

| Event | DSH trigger | `matcher` subject | Kind |
|---|---|---|---|
| `pre-tool` | before a tool call | tool name | decision |
| `agent-status` | an agent changes between `idle` and `running` | new status | observer |
| `approval-request` | an approval request is waiting | tool name | observer |
| `user-questions-request` | a user-question request is waiting | first question intent kind, or `question` | observer |
| `agent-created` | an agent becomes ready | start source | observer |
| `agent-disposed` | an agent leaves the registry | agent id | observer |

DSH event names (`tools/pre-execute`, `agent/status`, `approval/request`, `user-questions/request`, `agent/created`, `agent/disposed`) and PascalCase names (`PreToolUse`, `AgentStatus`, `ApprovalRequest`, `UserQuestionsRequest`, `AgentCreated`, `AgentDisposed`) are accepted as aliases.

```yaml
hooks:
  - id: notify-plan-review
    event: user-questions-request
    matcher: '^plan-review$'
    command: ['node', '<absolute-path-to-hook.mjs>']
```

Observer payloads use the same envelope plus `event`, `agent_id`, `session_id`, `cwd`, `subagent`, and `guard`. An agent status payload also carries `status` and `previous_status`:

```json
{
  "hook_event_name": "AgentStatus",
  "event": "agent-status",
  "agent_id": "agent-id",
  "session_id": "session-id",
  "cwd": "D:\\work\\project",
  "subagent": false,
  "status": "idle",
  "previous_status": "running",
  "guard": { "version": 1, "project_root": "D:\\work\\project" }
}
```

Approval requests add `tool_name`, `reason`, and `call_id`. User-question requests add `questions`, `question_count`, `call_id`, and `timed`. Agent creation adds `source`. `DSH_POLICY_GUARD_EVENT` is set to the event name (`AgentStatus`, `ApprovalRequest`, `UserQuestionsRequest`, `AgentCreated`, `AgentDisposed`). Exit 0 counts as success regardless of stdout. Non-zero exits, timeouts, and spawn failures are logged as `DSH_POLICY_GUARD_EVENT_HOOK_FAILED` and never block the tool, approval, or question flow.

The plugin's approval and user-question listeners are passive taps. They register before the answerer chain, call `next()`, and never answer an approval or question themselves.

### Drop-in hook directory

By default, the plugin reads immediate `*.json` files from `$DSH_HOME/dsh-policy-guard/hooks` (normally `~/.dsh/dsh-policy-guard/hooks`). The plugin does not create this directory; create it when you want to add manifests. Every event rescans this directory, so adding, changing, or removing files takes effect without reloading the plugin. Each file may contain one hook object, an array of hook objects, or `{ "hooks": [...] }`. An omitted `id` is derived from the file name and list index; an omitted `event` remains `pre-tool`.

```json
{
  "hooks": [
    {
      "id": "approval-log",
      "event": "approval-request",
      "matcher": "^pwsh$",
      "command": ["node", "C:/Users/you/.dsh/dsh-policy-guard/scripts/log-event.mjs"]
    }
  ]
}
```

Set `hooksDir` to another directory to relocate it, or `false` to disable the drop-in directory; relative values resolve against DSH home. A malformed hook file is a configuration error: tool calls stay blocked with `DSH_POLICY_GUARD_CONFIG` until it is fixed, while observer events log the error and keep using valid files. Hooks in the inline `hooks` configuration take effect after the plugin reloads; scripts in the drop-in directory are launched fresh on each event.

## Notifications

Set `notifications: true` to enable optional built-in Windows notifications. It is off by default. When enabled, the plugin submits a Windows system toast notification for:

- a root agent moving from `running` to `idle`;
- an approval request;
- a user-question request.

The idle message is sent once per running-to-idle transition and is skipped for subagent agents, so it does not duplicate later approval or question prompts. Messages follow the system locale (`zh` or `en`). The helper is bundled at `bin/toast.ps1`; no external script directory is required. It uses the Windows PowerShell toast application identity, so Windows may label the notification as Windows PowerShell. If the native toast path is unavailable or fails, the helper falls back to a non-blocking, always-on-top window. Built-in notifications require Windows. On other platforms, keep `notifications: false` and use an observer hook to call a platform-specific notifier. To customize the wording or behavior, set `notifications: false` and add your own event hooks.

## Path and asset protection

`write`, `edit`, and `apply_patch` targets are resolved against the session workspace and checked. For `apply_patch`, every Add/Update/Delete path and every Move destination is checked; malformed patch input fails closed. `apply_patch` Delete File is also blocked as `hard-delete`, not just as a path violation.

Shell commands are tokenized and checked for common write effects: output redirections, `tee`, PowerShell `Out-File`/`Set-Content`/`Add-Content`/`New-Item`/`Copy-Item`/`Move-Item`/`Invoke-WebRequest -OutFile`, POSIX `cp`/`mv`/`touch`/`mkdir`/`ln`/`sed -i`, `curl -o`, `wget -O`, and the bundled recycle helpers. The scanner follows `cd`/`Set-Location` for subsequent relative writes and expands common environment paths such as `~`, `$HOME`, and `$env:USERPROFILE`.

A write is allowed when it is inside one of these roots and no protected pattern matches:

- the session workspace;
- the platform temporary directory, unless `allowTemp: false`;
- each entry in `allowedWriteRoots` (relative entries resolve against the session workspace).

Protected patterns are checked before writable roots. The default set is:

```text
~/.dsh/**
~/.claude/**
~/.claude.json
~/.claude.json.*
~/.codex/**
~/.kimi/**
~/.agents/**
.dsh/**
.dsh-policy-guard/**
.claude/**
.codex/**
.kimi/**
.agents/**
.githooks/**
.git
.git/**
**/AGENTS.md
**/CLAUDE.md
```

When `DSH_HOME` or `DSH_PROFILE_DIR` is set, those directories are also protected. Patterns use `*`, `?`, and `**`; `/**` at the end also matches the directory itself. Tilde-prefixed patterns resolve against the user home, absolute patterns stay absolute, and other patterns resolve against the session workspace. Use `additionalProtectedPaths` to extend the defaults or `protectedPaths` to replace them.

Paths are compared lexically after `path.resolve`; the guard does not resolve symbolic links or directories on another execution host. The DSH filesystem sandbox remains the authoritative write boundary.

## Maintenance gate

The primary gate is `$DSH_HOME/MAINTENANCE`, normally `~/.dsh/MAINTENANCE`. The user creates and removes it by hand. When it exists, this plugin skips its checks (including the configuration lockdown) and logs each bypassed call with `pack: maintenance`. DSH's own sandbox, approvals, and other plugins still apply.

The gate file is protected: guarded file writes, shell writes, and `apply_patch` cannot create or change it, even with `mode: auto`. Additional gates can be added with `gates`; for example, `gates: ['~/.claude/MAINTENANCE']` makes the existing Claude Code gate open this guard too. Extra relative gate paths resolve against DSH home.

## Audit logging

The plugin appends JSON Lines to `$DSH_HOME/dsh-policy-guard/audit.jsonl` by default. Set `logPath: false` to disable auditing. Relative `logPath` values resolve against DSH home.

Denied, asked, failed, and observer-hook-error records are always logged. Allowed calls are logged only when `logAllowed: true`. Maintenance-gate bypasses are always logged. Records include:

`time`, `event`, `tool`, `callId`, `sessionId`, `cwd`, `layer` (`pre-execute`, `guard`, or `event-hook`), `decision`, `code`, `pack`, `summary`, `hook`, `hookEvent`, `hookCode`, `exitCode`, `reason`, `error`, and `gate`.

Tool decisions use `event: "preToolUse"`. Observer-hook failures use `event: "eventHook"` and name the triggering event in `hookEvent`.

Fields that do not apply to a record are omitted. The log does not contain full file-write contents. Command snippets and paths can still be sensitive; protect the log file accordingly. If the log cannot be written, the plugin warns once through the Host logger and keeps enforcing policy.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `mode` | `deny` | `deny` blocks built-in hits. `auto` asks when the session approval policy is `ask` and denies otherwise. |
| `disabledPacks` | `[]` | Pack ids to skip. `all` disables every pack listed under [Built-in packs](#built-in-packs) except the always-on `maintenance-gate` protection. |
| `hooks` | `[]` | User hook scripts. Policy hooks default to `event: pre-tool`; see [Custom policy hooks](#custom-policy-hooks) and [Event hooks and hook directory](#event-hooks-and-hook-directory). |
| `hooksDir` | `$DSH_HOME/dsh-policy-guard/hooks` | Directory scanned for hot-reloaded `*.json` hook manifests. Set `false` to disable. |
| `notifications` | `false` | Enable the built-in Windows toast notifications. |
| `protectedPaths` | built-in list | Replaces the default protected pattern list. |
| `additionalProtectedPaths` | `[]` | Appends extra protected patterns. |
| `allowedWriteRoots` | `[]` | Extra writable roots. Relative paths resolve against the session workspace. Protected patterns still win. |
| `allowTemp` | `true` | Allow writes under the platform temporary directory. |
| `gates` | `[]` | Extra maintenance gate files. The default `$DSH_HOME/MAINTENANCE` is always active. |
| `mcpReadOnlyPrefixes` | list above | Read-only MCP tool prefixes. |
| `mcpAllowedTools` | `[]` | Case-insensitive wildcard patterns, matched against the full MCP tool name, that allow non-read-only calls. |
| `scheduleReadOnlyTools` | `['schedule_list', 'schedule_view']` | Schedule tool names that stay read-only. Other `schedule_*` names are restricted. |
| `logPath` | `$DSH_HOME/dsh-policy-guard/audit.jsonl` | Audit log file, or `false` to disable logging. |
| `logAllowed` | `false` | Log allowed calls in addition to non-allow decisions. |

Any invalid field is collected into a configuration error. Malformed files in `hooksDir` also count as configuration errors for tool calls. While errors exist, every tool call is denied with `DSH_POLICY_GUARD_CONFIG` and logged, until the user fixes the configuration or opens a maintenance gate. A typo is therefore deliberately fail-closed.

Error codes used by decisions and audit records: `DSH_POLICY_GUARD_DENIED` for built-in pack denials, `DSH_POLICY_GUARD_CONFIG` for invalid configuration, `DSH_POLICY_GUARD_FAILED` for parse or internal guard failures, `DSH_POLICY_GUARD_HOOK_DENIED` for policy hook denials unless the hook supplies `code`, `DSH_POLICY_GUARD_HOOK_FAILED` for policy hook timeouts, spawn failures, non-standard exits, and invalid output, and `DSH_POLICY_GUARD_EVENT_HOOK_FAILED` for observer hook failures (audit only). A hook failure's specific diagnostic is recorded in `hookCode`.

## Compatibility and limits

- This plugin is a tripwire, not a sandbox. DSH's file sandbox, permission presets, approvals, and the operating system remain authoritative.
- It observes model tool calls through `tools/pre-execute` and `tools.guard`, and taps agent, approval, user-question, and agent-lifecycle events for observer hooks and notifications. Direct service calls, other UI actions, terminal keystrokes, and tools registered under unexpected names are outside its scope.
- Command inspection is heuristic tokenization plus rule matching. Aliases, wrappers not listed above, inline interpreters, heredocs, generated scripts, obfuscation, and commands assembled at runtime can evade it; ordinary text can also be over-matched. Detection rules are broad by design.
- Path checks are lexical. Symbolic links, Windows normalization corner cases, remote execution hosts, and changes made through unreviewed tools are not resolved. The shell scanner skips writes whose paths remain dynamic or ambiguous.
- MCP read-only detection is name-based. It does not read MCP annotations. Use `mcpAllowedTools` for intentional exceptions.
- Hooks are trusted local code. They can do anything the Host user can do, and their stdout is size-limited. A slow policy hook delays the tool call until its timeout. Observer hooks run detached; a failing observer hook is logged and does not block the underlying event.
- The approval and user-question listeners are passive taps registered ahead of answerers; they always call `next()` and never answer for the user. They depend on DSH 0.3.x event names and must be re-checked when upgrading DSH.
- Built-in notifications use the Windows PowerShell toast identity, are Windows-only, and are disabled by default. The hook directory is rescanned on every event; a malformed manifest fails closed for tool calls.
- The plugin enforces built-in denials in a monotonic `tools.guard`; policy-hook decisions are raised in `tools/pre-execute`. If another plugin returns an allow without delegating through the waterfall, the built-in guard still runs, but policy hooks may not.
- If the plugin is disabled, unloaded, or fails to load, none of its checks run. An invalid configuration while it is loaded blocks tool calls instead.
- The built-in tool names target DSH 0.3.x: `pwsh`, `bash`, `write`, `edit`, `apply_patch`, `mcp__*`, and `schedule_*`. A future tool with write effects needs a matching pack update or a policy hook.
- Deletion through the shell helper is limited to what the `bin/recycle.ps1` or `bin/recycle.sh` helper will accept; the helper refuses drive roots and the Windows system directory.

## Contributing

Contributions are welcome. Open an issue to report a bug or propose a change, keep pull requests focused, and add tests for behavior changes. Run `node --test` before submitting. Do not include secrets or other sensitive data in issues or pull requests; report security problems privately to the author.

## License

MIT. See [LICENSE](LICENSE).

## Milestones

| Status | Milestone |
|---|---|
| Completed | v0.3.0: user event hooks, hot-reloaded hook directory, optional Windows notifications, and event-hook audit records |
| Completed | v0.2.0: built-in packs, MCP and schedule restrictions, path and asset protection, custom policy hooks, maintenance gate, fail-closed handling, and audit log |
| In Progress | None |
| Todo | None |

## Author

- **Author**: yinlb (yinlb3@foxmail.com)

**Last Updated**: 2026-12-16

[中文](README_cn.md)
