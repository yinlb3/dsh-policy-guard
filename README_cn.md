<p align="center" style="font-size: 24px; border: none;">
  <a href="README.md">English</a> | <strong>中文</strong>
</p>

# dsh-policy-guard

在 DeepSeek Harness 中守卫工具调用并运行用户事件钩子，提供策略包、路径规则和审计日志。

[![DSH 0.3.x](https://img.shields.io/badge/DSH-0.3.x-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## 目录

- [安装](#安装)
- [用法](#用法)
- [内置策略包](#内置策略包)
- [自定义策略脚本](#自定义策略脚本)
- [事件钩子与钩子目录](#事件钩子与钩子目录)
- [通知](#通知)
- [路径与资产保护](#路径与资产保护)
- [维护门](#维护门)
- [审计日志](#审计日志)
- [配置](#配置)
- [兼容性与限制](#兼容性与限制)
- [贡献](#贡献)
- [许可证](#许可证)
- [里程碑](#里程碑)
- [作者](#作者)

## 安装

要求 DSH 0.3.x；支持的版本范围写在 `engines.dsh` 中，已按 DSH 0.3.0-rc.2 验证。

克隆或下载本仓库。在 DSH 中打开 **Plugins**，选择 **Add plugin**，再选中本仓库目录。本地安装会链接该目录，请保留目录位置。插件没有依赖，也不需要构建。

已安装 DSH CLI 时，也可以在包含本仓库的目录中执行：

```sh
dsh plugin --profile <profile> add ./dsh-policy-guard
```

将 `<profile>` 替换为当前 profile 名称；使用 Desktop 时请先退出 DSH 再执行。贡献者可运行 `node --test` 执行测试。

## 用法

插件注册 `tools/pre-execute` 策略、单调的 `tools.guard`，以及 DSH 的 Agent、审批、用户提问和 Agent 生命周期事件监听器。如果其他监听器在 pre-execute 阶段短路放行，guard 仍会重新检查内置拒绝。每次工具调用在分发前按以下顺序处理：

1. 检查维护门文件。
2. 检查配置错误，包括格式错误的钩子文件。
3. 用内置策略包检查工具调用。
4. 内置策略未直接拒绝时，运行匹配的自定义策略脚本。
5. 返回内置拒绝、请求批准，或放行。

事件监听器驱动事件钩子和可选通知，不裁决工具调用、审批或回答。

默认 `mode: deny`：命中内置规则就直接拦截，并在返回的 `ACTION:` 行中要求模型选择允许的替代方案。`mode: auto` 下，若会话审批策略为 `ask`，内置命中会请求批准；否则拒绝。两种模式下，维护门文件写入和配置错误始终是硬性拒绝。

0.2.0 版把默认值从 `auto` 改为 `deny`。如果希望内置命中走审批提示，请设置 `mode: auto`。

0.3.0 版增加了用户事件钩子、可热加载的钩子目录和可选 Windows 通知。

在生效的 DSH profile 的 `cordis.patch.yml` 中配置该行：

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

未写出的字段使用[配置](#配置)中的默认值。策略脚本应放在 `~/.dsh/dsh-policy-guard/scripts/` 这类默认受保护的位置，并传入绝对路径，因为该 hook 行对所有会话生效，脚本缺失时会失败关闭。脚本由用户手动创建，或在维护门打开时创建。

## 内置策略包

| 策略包 ID | 拦截内容 |
|---|---|
| `hard-delete` | `rm`、`del`、`erase`、`rd`、`rmdir`、`unlink`、`shred`、`Remove-Item`、`Clear-Content` 等删除命令；`find ... -delete`；`truncate -s 0`；`mv ... /dev/null`；以及 `apply_patch` 的 Delete File 操作。 |
| `destructive-git` | `git reset --hard`、`git clean`、`git checkout --` / `.` / `-f`、`git restore`、`git branch -D`、`git filter-branch` / `filter-repo`、带剪枝的 `git gc`、`git reflog expire`、`git stash drop` / `clear`、`git tag -d`、`git update-ref -d`。支持 `-C`、`-c` 这类全局选项。 |
| `upload-or-publish` | `git push`、`scp`/`sftp`/`ftp`/`rclone`/`azcopy`、`curl` 上传与数据方法、`wget` POST、包发布、`docker push`、`gh` 发布上传、`certutil -urlcache`、`bitsadmin /transfer`、POST/PUT/PATCH/DELETE Web cmdlet、下载执行 cmdlet，以及复制/移动到 UNC 路径。 |
| `package-environment` | `conda`、`pip`、`uv` 的环境修改，包括 `python -m pip` 安装。允许 `pip list`、`conda list`、`conda env list`、`uv pip list`、`uv tree` 等常见只读查询。 |
| `listener-or-backdoor` | Python/PHP HTTP 服务、netcat 监听与 `-e` 会话、`socat` 监听、SSH `-L`/`-R`/`-D` 转发、隧道工具、编码或隐藏 PowerShell 启动、`Invoke-Expression` / `iex`。 |
| `system-damage` | 磁盘格式化、分区与擦除工具，关机重启命令，`taskkill`，`bcdedit`，`mkfs`，`dd of=/dev/...`，`wipefs`，`cipher /w`，注册表与计划任务写入，服务创建/控制，卷影副本删除，事件日志清理，BitLocker 修改，systemd 电源状态修改，`crontab -r`，以及本地账户修改。 |
| `mcp-non-readonly` | 任意工具名不是只读的 `mcp__<server>__<tool>` 调用。 |
| `scheduled-task` | 会修改任务的 DSH `schedule_*` 工具，以及 `CronCreate`/`CronDelete` 这类任务工具。 |
| `path-boundary` | 写到会话工作区及已配置可写根之外的路径。 |
| `protected-asset` | 写到匹配 `protectedPaths` 和 `additionalProtectedPaths` 的路径，默认包括 DSH、客户端、指令文件、Git hook 和守卫策略文件。 |
| `maintenance-gate` | 创建或修改维护门文件。此项始终强制执行，不受 `disabledPacks` 影响。 |

硬删除必须改为移入回收站。拒绝信息会给出助手路径和可直接使用的命令。插件附带：

- Windows 使用 `bin/recycle.ps1`：`& "<plugin-dir>\\bin\\recycle.ps1" -Paths <path> [<path> ...]`
- Unix 类系统使用 `bin/recycle.sh`：`bash "<plugin-dir>/bin/recycle.sh" <path> [<path> ...]`

Windows 助手通过 `Microsoft.VisualBasic.FileIO.FileSystem` 的 `SendToRecycleBin` 移入回收站；POSIX 助手在可用时使用 `gio trash` 或 `trash-put`。

MCP 工具按 `mcp__<server>__<tool>` 识别。默认只读前缀为 `get`、`list`、`search`、`read`、`fetch`、`query`、`describe`、`check`、`find`、`status`；前缀必须是完整词元，所以 `get_issue`、`getIssue` 属于只读，而 `listen` 不属于。`mcp__<server>__load_tools` 始终允许。用 `mcpAllowedTools` 的通配符模式显式添加例外。

DSH 的 `schedule_list` 和 `schedule_view` 是只读工具，其余 `schedule_*` 调用受限制。只读集合可配置。

## 自定义策略脚本

策略脚本在工具分发前运行。它可以允许、请求批准或拒绝，但只能收紧内置决定：不能把内置拒绝变为放行，也不能取消 `mode: auto` 所需的批准。

策略钩子使用 `pre-tool` 事件。观察事件的钩子见[事件钩子与钩子目录](#事件钩子与钩子目录)。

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

`command` 为数组时直接启动进程；为字符串时经平台 shell 执行。`matcher` 是匹配 DSH 工具名的 JavaScript 正则，省略则对每个工具运行。`timeoutMs` 默认 10000，最大 600000。策略钩子也可以写 `event`；默认是 `pre-tool`，也可写成 `PreToolUse`。

每个脚本从 stdin 收到一个 JSON 对象：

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

没有值的字段会省略。`builtin_action` 为 `allow` 或 `ask`；任一策略包命中时会同时给出 `builtin_pack` 和 `builtin_summary`。内置 `deny` 不会调用脚本。顶层字段沿用 Claude Code PreToolUse 的输入命名，已有读取 `tool_name`、`tool_input`、`cwd` 的命令守卫脚本可以复用。DSH 工具名与 Claude Code 不同（例如用 `pwsh`、`bash` 而不是 `Bash`），请相应设置 matcher。

脚本应在 stdout 输出一个 JSON 决定：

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

可接受的 `decision` 值为 `allow`（也接受 `approve`/`approved`）、`deny`（也接受 `block`/`blocked`）和 `ask`。`displayReason` 支持 `en` 和 `zh`，用于批准提示。也接受 Claude 风格的 `hookSpecificOutput.permissionDecision`，以及 `permissionDecisionReason` 和 `reason` 字段。`code` 只能包含字母、数字、点、下划线或连字符。

退出码语义：

| 退出或输出 | 结果 |
|---|---|
| 退出 0，stdout 为空 | 放行 |
| 退出 0，合法 JSON 决定 | 采用该决定 |
| 退出 2 | 拒绝，以 stderr 作为原因 |
| 其他非零退出、信号、超时、启动失败或输出超限 | 失败关闭：拒绝并返回 `DSH_POLICY_GUARD_HOOK_FAILED` |
| 退出 0，但 JSON 非法或决定非法 | 失败关闭：拒绝并返回 `DSH_POLICY_GUARD_HOOK_FAILED` |

不要把日志写到 stdout，请写到 stderr 或文件。stdout 只用于决定对象。脚本以 Host 用户权限在会话工作区运行，继承 Host 环境变量，并附带 `env` 配置、`DSH_POLICY_GUARD_EVENT` 和 `DSH_POLICY_GUARD_HOOK_ID`。策略钩子的 `DSH_POLICY_GUARD_EVENT` 为 `PreToolUse`。不读取 stdin 且不输出内容的脚本同样合法。

`examples/policy.mjs` 提供了可运行示例。请手动复制到 `~/.dsh/dsh-policy-guard/scripts/policy.mjs` 这类每个会话都能访问的受保护位置，并按上面的方式以绝对路径注册。

## 事件钩子与钩子目录

钩子还可以订阅工具调用之外的 DSH 事件。观察钩子不能允许、询问或拒绝；它们的 stdout 会被忽略，失败会记录日志，但不阻塞事件。它们用于通知、诊断和其他副作用。

| 事件 | DSH 触发时机 | `matcher` 匹配对象 | 类型 |
|---|---|---|---|
| `pre-tool` | 工具调用前 | 工具名 | 裁决 |
| `agent-status` | Agent 在 `idle` 与 `running` 之间变化 | 新状态 | 观察 |
| `approval-request` | 出现等待中的审批请求 | 工具名 | 观察 |
| `user-questions-request` | 出现等待中的用户提问请求 | 第一个问题的意图类型，或 `question` | 观察 |
| `agent-created` | Agent 已就绪 | 启动来源 | 观察 |
| `agent-disposed` | Agent 离开注册表 | Agent id | 观察 |

也接受 DSH 事件名（`tools/pre-execute`、`agent/status`、`approval/request`、`user-questions/request`、`agent/created`、`agent/disposed`）和 PascalCase 名（`PreToolUse`、`AgentStatus`、`ApprovalRequest`、`UserQuestionsRequest`、`AgentCreated`、`AgentDisposed`）作为别名。

```yaml
hooks:
  - id: notify-plan-review
    event: user-questions-request
    matcher: '^plan-review$'
    command: ['node', '<absolute-path-to-hook.mjs>']
```

观察事件在相同信封上附带 `event`、`agent_id`、`session_id`、`cwd`、`subagent` 和 `guard`。Agent 状态事件还附带 `status` 和 `previous_status`：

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

审批请求附带 `reason`、`tool_name` 和 `call_id`。用户提问请求附带 `questions`、`question_count`、`call_id` 和 `timed`。Agent 创建事件附带 `source`。`DSH_POLICY_GUARD_EVENT` 会设为事件名（`AgentStatus`、`ApprovalRequest`、`UserQuestionsRequest`、`AgentCreated`、`AgentDisposed`）。退出 0 视为成功，stdout 内容被忽略。非零退出、超时和启动失败会记录为 `DSH_POLICY_GUARD_EVENT_HOOK_FAILED`，绝不阻塞工具、审批或提问流程。

插件的审批和用户提问监听器只是被动观察：它们在应答器链之前注册，调用 `next()`，绝不代替用户回答审批或提问。

### 投放式钩子目录

默认情况下，插件读取 `$DSH_HOME/dsh-policy-guard/hooks`（通常为 `~/.dsh/dsh-policy-guard/hooks`）下直属的 `*.json` 文件。插件不会自动创建该目录；需要投放钩子时请自行创建。每次事件都会重新扫描该目录，因此增删改文件无需重载插件即可生效。每个文件可以包含一个 hook 对象、hook 对象数组，或 `{ "hooks": [...] }`。省略的 `id` 由文件名和列表序号生成；省略的 `event` 保持 `pre-tool`。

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

用 `hooksDir` 可改到其他目录（相对路径按 DSH 主目录解析），设为 `false` 可关闭投放式目录。格式错误的钩子文件属于配置错误：工具调用会以 `DSH_POLICY_GUARD_CONFIG` 阻塞，直到修复；观察事件会记录该错误并继续使用有效文件。内联 `hooks` 配置的修改需要重载插件后才生效；投放式目录中的脚本在每次事件时重新启动。

## 通知

设置 `notifications: true` 可启用可选的 Windows 内置通知，默认关闭。启用后，插件会发送 Windows 系统 Toast 通知显示：

- 根 Agent 从 `running` 变为 `idle`；
- 等待中的审批请求；
- 等待中的用户提问请求。

空闲提示只在每次 `running` 到 `idle` 的变化后发送一次，并跳过子 Agent，因此不会与之后的审批或提问提示重复。消息跟随系统语言（`zh` 或 `en`）。脚本已随包提供于 `bin/toast.ps1`，不需要依赖外部脚本目录。它使用 Windows PowerShell 的 Toast 应用标识，因此系统可能把通知来源显示为 Windows PowerShell。原生 Toast 路径不可用或失败时，会回退到非阻塞、置顶的提示窗体。内置通知仅支持 Windows。其他平台上请保持 `notifications: false`，并使用观察钩子调用平台对应的通知程序。要自定义文案或行为，关闭 `notifications` 并加入自己的事件钩子即可。

## 路径与资产保护

`write`、`edit` 和 `apply_patch` 的目标路径会相对会话工作区解析并检查。`apply_patch` 会检查每个 Add/Update/Delete 路径和 Move 目标；补丁语法错误时失败关闭。`apply_patch` 的 Delete File 还会按 `hard-delete` 拦截，而不只是路径违规。

Shell 命令会被分词并检查常见写入行为：输出重定向、`tee`、PowerShell 的 `Out-File`/`Set-Content`/`Add-Content`/`New-Item`/`Copy-Item`/`Move-Item`/`Invoke-WebRequest -OutFile`、POSIX 的 `cp`/`mv`/`touch`/`mkdir`/`ln`/`sed -i`、`curl -o`、`wget -O`，以及插件自带的回收站助手。扫描器会跟踪 `cd`/`Set-Location` 后的相对路径，并展开 `~`、`$HOME`、`$env:USERPROFILE` 等常见环境路径。

路径位于以下任一可写根内，且不匹配受保护模式时才允许：

- 会话工作区；
- 平台临时目录（`allowTemp: false` 时除外）；
- `allowedWriteRoots` 中的每一项（相对路径按会话工作区解析）。

受保护模式先于可写根检查。默认集合为：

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

设置 `DSH_HOME` 或 `DSH_PROFILE_DIR` 时，对应目录也会受保护。模式支持 `*`、`?` 和 `**`；末尾的 `/**` 同时匹配目录本身。`~` 开头的模式按用户主目录解析，绝对路径保持绝对，其他模式按会话工作区解析。用 `additionalProtectedPaths` 扩展默认值，或用 `protectedPaths` 替换默认值。

路径在 `path.resolve` 后按词法比较；守卫不解析符号链接或其他执行主机上的目录。DSH 文件系统沙箱仍是权威写入边界。

## 维护门

主维护门是 `$DSH_HOME/MAINTENANCE`，通常为 `~/.dsh/MAINTENANCE`。由用户手动创建和删除。文件存在时，本插件跳过自己的全部检查（包括配置错误锁定），并为每次绕过请求记录 `pack: maintenance`。DSH 自身的沙箱、审批和其他插件仍然生效。

维护门文件受保护：受守卫管理的文件写入、Shell 写入和 `apply_patch` 都不能创建或修改它，`mode: auto` 下也一样。可通过 `gates` 增加额外维护门；例如 `gates: ['~/.claude/MAINTENANCE']` 可让已有的 Claude Code 维护门同时放行本守卫。额外的相对维护门路径按 DSH 主目录解析。

## 审计日志

插件默认把 JSON Lines 追加到 `$DSH_HOME/dsh-policy-guard/audit.jsonl`。`logPath: false` 可关闭审计。相对 `logPath` 按 DSH 主目录解析。

默认记录拒绝、请求批准、失败和观察钩子错误；`logAllowed: true` 时也记录放行。维护门绕行始终记录。记录字段包括：

`time`、`event`、`tool`、`callId`、`sessionId`、`cwd`、`layer`（`pre-execute`、`guard` 或 `event-hook`）、`decision`、`code`、`pack`、`summary`、`hook`、`hookEvent`、`hookCode`、`exitCode`、`reason`、`error`、`gate`。

工具裁决使用 `event: "preToolUse"`。观察钩子错误使用 `event: "eventHook"`，并在 `hookEvent` 中记录触发事件。

不适用的字段会省略。日志不包含文件写入的完整内容；但命令片段和路径仍可能敏感，请注意保护日志文件。如果日志无法写入，插件通过 Host logger 警告一次，并继续执行策略。

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mode` | `deny` | `deny` 直接拒绝内置命中。`auto` 在会话审批策略为 `ask` 时请求批准，否则拒绝。 |
| `disabledPacks` | `[]` | 要跳过的策略包 ID。`all` 禁用[内置策略包](#内置策略包)中的全部策略包，但始终执行的 `maintenance-gate` 保护除外。 |
| `hooks` | `[]` | 用户钩子脚本。策略钩子默认 `event: pre-tool`；见[自定义策略脚本](#自定义策略脚本)和[事件钩子与钩子目录](#事件钩子与钩子目录)。 |
| `hooksDir` | `$DSH_HOME/dsh-policy-guard/hooks` | 扫描可热加载的 `*.json` 钩子清单的目录；设为 `false` 关闭。 |
| `notifications` | `false` | 启用内置 Windows Toast 通知。 |
| `protectedPaths` | 内置列表 | 替换默认受保护模式列表。 |
| `additionalProtectedPaths` | `[]` | 追加额外受保护模式。 |
| `allowedWriteRoots` | `[]` | 额外可写根；相对路径按会话工作区解析。受保护模式仍然优先。 |
| `allowTemp` | `true` | 允许写入平台临时目录。 |
| `gates` | `[]` | 额外维护门文件。默认 `$DSH_HOME/MAINTENANCE` 始终有效。 |
| `mcpReadOnlyPrefixes` | 上表列表 | MCP 只读工具前缀。 |
| `mcpAllowedTools` | `[]` | 不区分大小写的通配符模式，匹配完整 MCP 工具名，用于放行非只读调用。 |
| `scheduleReadOnlyTools` | `['schedule_list', 'schedule_view']` | 保持只读的计划任务工具名；其他 `schedule_*` 名称受限制。 |
| `logPath` | `$DSH_HOME/dsh-policy-guard/audit.jsonl` | 审计日志文件；设为 `false` 关闭。 |
| `logAllowed` | `false` | 除拒绝、请求批准和失败记录外，是否也记录放行调用。 |

任何非法字段都会汇总为配置错误。`hooksDir` 中格式错误的文件对工具调用同样按配置错误处理。存在错误时，所有工具调用都以 `DSH_POLICY_GUARD_CONFIG` 拒绝并记录，直到用户修正配置或打开维护门。打字错误因此会按失败关闭处理。

裁决和审计记录中的错误码：`DSH_POLICY_GUARD_DENIED` 表示内置策略包拒绝，`DSH_POLICY_GUARD_CONFIG` 表示配置非法，`DSH_POLICY_GUARD_FAILED` 表示解析或守卫内部失败，`DSH_POLICY_GUARD_HOOK_DENIED` 表示策略脚本拒绝（脚本自带 `code` 时除外），`DSH_POLICY_GUARD_HOOK_FAILED` 表示策略脚本超时、启动失败、非标准退出或输出非法，`DSH_POLICY_GUARD_EVENT_HOOK_FAILED` 表示观察钩子失败（仅记录审计）。钩子失败的具体诊断记录在 `hookCode` 中。

## 兼容性与限制

- 本插件是绊线，不是沙箱。DSH 文件沙箱、权限预设、审批和操作系统仍是权威边界。
- 它通过 `tools/pre-execute` 和 `tools.guard` 观察模型工具调用，并监听 Agent、审批、用户提问和 Agent 生命周期事件以驱动观察钩子和通知。直接服务调用、其他界面操作、终端按键以及以意外名称注册的工具不在范围内。
- 命令检查是启发式分词加规则匹配。上层别名、未列出的包装器、内联解释器、here-doc、运行时生成的脚本、混淆和拼装命令可能绕过；普通文本也可能误报。检测规则有意偏宽。
- 路径检查是词法的。符号链接、Windows 规范化边界情况、远程执行主机和通过未审查工具做的修改不会被解析。Shell 扫描器会跳过路径为动态或含义不明确的写入。
- MCP 只读判断基于名称，不读取 MCP 注解。需要例外时用 `mcpAllowedTools`。
- 钩子是受信任的本地代码，能做 Host 用户能做的任何事；stdout 有大小限制。慢的策略钩子会阻塞工具调用直到超时；观察钩子在后台运行，失败只记录，不阻塞对应事件。
- 审批和用户提问监听器是注册在应答器之前的被动观察者；它们总是调用 `next()`，不代替用户回答。它们依赖 DSH 0.3.x 的事件名称，升级 DSH 时需重新核对。
- 内置通知使用 Windows PowerShell 的通知应用标识，仅支持 Windows 且默认关闭。钩子目录在每次事件时重新扫描；清单格式错误会对工具调用按失败关闭处理。
- 内置拒绝由单调的 `tools.guard` 强制执行；策略脚本决定在 `tools/pre-execute` 中提出。若其他插件不调用 `next()` 就返回放行，内置 guard 仍会运行，但策略脚本可能不会运行。
- 插件被禁用、卸载或加载失败时，所有检查都不生效。插件加载期间若配置非法，则所有工具调用会被阻塞。
- 内置工具名针对 DSH 0.3.x：`pwsh`、`bash`、`write`、`edit`、`apply_patch`、`mcp__*`、`schedule_*`。未来带有写入效果的新工具需要更新策略包或使用策略脚本。
- 通过 Shell 助手删除受限于 `bin/recycle.ps1` 或 `bin/recycle.sh` 的检查；该助手拒绝磁盘根目录和 Windows 系统目录。

## 贡献

欢迎贡献。报告问题或提出改动时请先创建 issue；请保持 pull request 聚焦，行为变更需附带测试。提交前运行 `node --test`。请勿在 issue 或 pull request 中包含密钥或其他敏感信息；安全问题请私下联系作者。

## 许可证

MIT，见 [LICENSE](LICENSE)。

## 里程碑

| 状态 | 里程碑 |
|---|---|
| 已完成 | v0.3.0：用户事件钩子、可热加载的钩子目录、可选 Windows 通知与观察钩子审计记录 |
| 已完成 | v0.2.0：内置策略包、MCP 与定时任务限制、路径与资产保护、自定义策略脚本、维护门、失败关闭与审计日志 |
| 进行中 | 无 |
| 待办 | 无 |

## 作者

- **作者**：yinlb (yinlb3@foxmail.com)

**最后更新**：2026-12-16

[English](README.md)
