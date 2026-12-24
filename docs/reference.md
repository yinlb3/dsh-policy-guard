# Reference

Detailed policy packs, hook protocol, and runtime behavior of `dsh-policy-guard`. See [README.md](../README.md) for installation and basic usage.中文说明见 [README_cn.md](../README_cn.md)（进阶配置键与英文参考一一对应）。

## Built-in pack details

MCP tools are matched as `mcp__<server>__<tool>`. The default read-only prefixes are `get`, `list`, `search`, `read`, `fetch`, `query`, `describe`, `check`, `find`, and `status`; the prefix must be a complete token, so `get_issue` and `getIssue` qualify while `listen` does not. `mcp__<server>__load_tools` is always allowed. Add explicit exceptions with `mcpAllowedTools` wildcard patterns.

DSH's `schedule_list` and `schedule_view` are read-only; other `schedule_*` calls are restricted. The read-only set is configurable via `scheduleReadOnlyTools`.

The `blocked-tool` pack denies any tool whose name appears in `blockedTools` (default `['skill']`, compared case-insensitively). Like other built-in packs, it denies in `mode: deny`, follows the session approval policy in `mode: auto`, and can be turned off with `disabledPacks` or `blockedTools: []`. It is also registered as a `tools.guard` fallback denial.

Hard deletion must move files to the recycle bin. The denial includes the helper path and a usable invocation. The bundle ships:

- `bin/recycle.ps1` on Windows: `& "<plugin-dir>\bin\recycle.ps1" -Paths <path> [<path> ...]`
- `bin/recycle.sh` on Unix-like systems: `bash "<plugin-dir>/bin/recycle.sh" <path> [<path> ...]`

The Windows helper uses `Microsoft.VisualBasic.FileIO.FileSystem` with `SendToRecycleBin`. The POSIX helper uses `gio trash` or `trash-put` when available.

## Custom policy hooks

Policy hooks run user scripts before tool dispatch. A hook can allow, ask, or deny, but it can only tighten the built-in decision: it cannot turn a built-in deny into an allow, and it cannot remove an approval required by `mode: auto`.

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

A runnable example is in `examples/policy.mjs`. Copy it to a protected location that exists for every session, such as `~/.dsh/dsh-policy-guard/scripts/policy.mjs`, and register its absolute path.

## Event hooks and hook directory

Observer hooks cannot allow, ask, or deny; their stdout is ignored, and failures are logged without blocking the event.

| Event | DSH trigger | `matcher` subject | Kind |
|---|---|---|---|
| `pre-tool` | before a tool call | tool name | decision |
| `agent-status` | an agent changes between `idle` and `running` | new status | observer |
| `approval-request` | an approval request is waiting | tool name | observer |
| `user-questions-request` | a user-question request is waiting | first question intent kind, or `question` | observer |
| `agent-created` | an agent becomes ready | start source | observer |
| `agent-disposed` | an agent leaves the registry | agent id | observer |

DSH event names (`tools/pre-execute`, `agent/status`, `approval/request`, `user-questions/request`, `agent/created`, `agent/disposed`) and PascalCase names (`PreToolUse`, `AgentStatus`, `ApprovalRequest`, `UserQuestionsRequest`, `AgentCreated`, `AgentDisposed`) are accepted as aliases.

Observer payloads use the same envelope as policy hooks plus `event`, `agent_id`, `session_id`, `cwd`, `subagent`, and `guard`. An agent status payload also carries `status` and `previous_status`:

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

## Path and asset protection

`write`, `edit`, and `apply_patch` targets are resolved against the session workspace and checked. For `apply_patch`, every Add/Update/Delete path and every Move destination is checked; malformed patch input fails closed. `apply_patch` Delete File is also blocked as `hard-delete`, not just as a path violation.

Shell commands are tokenized and checked for common write effects: output redirections, `tee`, PowerShell `Out-File`/`Set-Content`/`Add-Content`/`New-Item`/`Copy-Item`/`Move-Item`/`Invoke-WebRequest -OutFile`, POSIX `cp`/`mv`/`touch`/`mkdir`/`ln`/`sed -i`, `curl -o`, `wget -O`, and the bundled recycle helpers. The scanner follows `cd`/`Set-Location` for subsequent relative writes and expands common environment paths such as `~`, `$HOME`, and `$env:USERPROFILE`.

A write is allowed when it is inside one of these roots and no protected pattern matches: the session workspace, the platform temporary directory (unless `allowTemp: false`), and each entry in `allowedWriteRoots` (relative entries resolve against the session workspace).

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

## Notifications

Desktop notifications are provided by the separate `policy-guard-notify` component row (`dsh-policy-guard/notify`), independent from the guard row (`policy-guard`). Enable the row to turn notifications on, or disable the row to turn them off without affecting the guard. Setting `enabled: false` in that row's `config` also disables toast delivery while the row is mounted.

When active, the notification row submits a Windows system toast for a root agent moving from `running` to `idle` (seeded from the live agent registry), an approval request, or a user-question request. The idle message fires once per running-to-idle transition and is skipped for subagent agents. Messages follow the system locale (`zh` or `en`). The helper is bundled at `bin/toast.ps1` and uses the Windows PowerShell toast application identity, so Windows may label the notification as Windows PowerShell. If the native toast path is unavailable or fails, the helper falls back to a non-blocking, always-on-top window. Built-in notifications require Windows. On other platforms, disable the Notifications row and use an observer hook to call a platform-specific notifier.

## Audit logging and error codes

The plugin appends JSON Lines to `$DSH_HOME/dsh-policy-guard/audit.jsonl` by default. Set `logPath: false` to disable auditing. Relative `logPath` values resolve against DSH home. Denied, asked, failed, and observer-hook-error records are always logged. Allowed calls are logged only when `logAllowed: true`. Maintenance-gate bypasses are always logged. If the log cannot be written, the plugin warns once through the Host logger and keeps enforcing policy.

Records include `time`, `event`, `tool`, `callId`, `sessionId`, `cwd`, `layer` (`pre-execute`, `guard`, or `event-hook`), `decision`, `code`, `pack`, `summary`, `hook`, `hookEvent`, `hookCode`, `exitCode`, `reason`, `error`, and `gate`. Fields that do not apply are omitted. The log does not contain full file-write contents, but command snippets and paths can still be sensitive.

Tool decisions use `event: "preToolUse"`. Observer-hook failures use `event: "eventHook"` and name the triggering event in `hookEvent`.

Error codes used by decisions and audit records: `DSH_POLICY_GUARD_DENIED` for built-in pack denials, `DSH_POLICY_GUARD_CONFIG` for invalid configuration, `DSH_POLICY_GUARD_FAILED` for parse or internal guard failures, `DSH_POLICY_GUARD_HOOK_DENIED` for policy hook denials unless the hook supplies `code`, `DSH_POLICY_GUARD_HOOK_FAILED` for policy hook timeouts, spawn failures, non-standard exits, and invalid output, and `DSH_POLICY_GUARD_EVENT_HOOK_FAILED` for observer hook failures (audit only). A hook failure's specific diagnostic is recorded in `hookCode`.
