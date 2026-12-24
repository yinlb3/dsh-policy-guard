<h3><a href="README.md">English</a> | <strong>中文</strong></h3>

# dsh-policy-guard

在 DeepSeek Harness 中守卫工具调用并提供独立桌面提醒：支持策略包、自定义钩子、实时设置面板与审计日志。

[![DSH](https://img.shields.io/badge/DSH-plugin-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## 目录

- [安装](#安装)
- [用法](#用法)
- [配置](#配置)
- [策略与事件钩子](#策略与事件钩子)
- [兼容性与限制](#兼容性与限制)
- [许可证](#许可证)
- [里程碑](#里程碑)
- [作者](#作者)

## 安装

本插件不声明 `engines.dsh` 范围，DSH 不会仅凭版本号停用插件。启动时会检查必需方法（`ctx.tools.guard`、`ctx.on`、`ctx.effect`、`ctx.get`），任一缺失即明确报错并拒绝加载。接口与事件负载已按 DSH `0.4.0-alpha.1` 核对。

可通过 DSH 插件管理器从 npm 安装 `dsh-policy-guard`，或在 **Plugins** → **Add plugin** 中选中本仓库目录。本地目录安装会链接该目录，请保留目录位置。无需构建；唯一的运行时依赖（`@deepseek-ai/schemastery`）由包管理器自动安装。已装 DSH CLI 时也可执行：

```sh
dsh plugin --profile <profile> add ./dsh-policy-guard
```

使用 DSH Desktop 时请先完全退出再执行 CLI 命令。

本包包含两个可独立启停的组件行（在 **插件 → 守卫与提醒** 详情页的“包含的组件”中）：**守卫**（`policy-guard`，拦截、钩子、设置面板与审计）和**提醒**（`policy-guard-notify`，仅桌面通知）。桌面提醒用提醒行的右侧开关单独开关，守卫用守卫行的开关单独启停。

贡献者安装依赖后运行测试：

```sh
npm ci
npm test
```

执行 `npm publish` 时会通过 `prepublishOnly` 自动先跑完整测试。版本变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 用法

每次工具调用前，插件按顺序检查配置合法性、内置策略包和匹配的策略钩子，然后放行、请求批准或拒绝。内置拒绝还会在单调的 `tools.guard` 中复查，避免其他监听器绕过。

默认 `mode` 为 `deny`（硬拒绝并附 `ACTION:` 提示）。`mode: auto` 下，若会话审批策略为 `ask`，内置命中请求批准，否则拒绝。配置错误和维护门在两种模式下都是硬拒绝。

常用开关直接在详情页的 **插件 → 守卫与提醒 → 设置** 面板中修改并保存。高级字段（如钩子）在生效 profile 的 `cordis.patch.yml` 中覆盖守卫行 `policy-guard`：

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

策略脚本请放在 `~/.dsh/dsh-policy-guard/scripts/` 这类受保护位置并传绝对路径；脚本缺失时会失败关闭。

| 策略包 ID | 拦截内容 |
|---|---|
| `hard-delete` | 删除命令（`rm`、`del`、`Remove-Item` 等）、`find -delete`、`apply_patch` Delete File。删除改用自带回收站助手。 |
| `destructive-git` | `git reset --hard`、`git clean`、强制 checkout/restore、删分支/标签、`filter-branch`/`filter-repo` 等破坏性 Git 操作。 |
| `upload-or-publish` | `git push`、`scp`/`sftp`/`ftp`/`rclone`、上传类 HTTP 方法（`curl`/`wget`/Web cmdlet）、`npm`/`yarn`/`pnpm` publish（含 `npm.cmd`）、`docker push`、UNC 复制。 |
| `package-environment` | `conda`、`pip`、`uv` 的环境修改或安装；只读列表查询放行。 |
| `listener-or-backdoor` | HTTP 服务、netcat/`socat` 监听、SSH 端口转发、隧道、隐藏/编码 PowerShell、`Invoke-Expression`/`iex`。 |
| `system-damage` | 磁盘格式化、关机重启、`taskkill`、`bcdedit`、注册表/服务写入、卷影副本或日志清理、账户变更。 |
| `mcp-non-readonly` | 不匹配只读规则的 `mcp__<server>__<tool>` 调用。 |
| `scheduled-task` | 会修改任务的 DSH `schedule_*` 调用和 `CronCreate`/`CronDelete` 类工具。 |
| `blocked-tool` | 拦截 `blockedTools` 中列出的工具（默认禁止 `skill` 工具）。 |
| `path-boundary` | 写到会话工作区及已配置可写根之外的路径。 |
| `protected-asset` | 写到 DSH、客户端、指令文件、Git hook 和守卫策略路径（可用 `protectedPaths` 配置）。 |
| `maintenance-gate` | 创建或修改维护门文件；始终强制执行。 |

详细匹配规则、只读前缀和回收站助手见英文参考 [docs/reference.md](docs/reference.md#built-in-pack-details)。

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mode` | `deny` | `deny` 硬拒内置命中；`auto` 在审批策略为 `ask` 时请求批准。 |
| `disabledPacks` | `[]` | 跳过的策略包 ID（`all` 跳过除 `maintenance-gate` 外全部）。 |
| `hooks` | `[]` | 内联用户钩子定义。 |
| `blockedTools` | `['skill']` | `blocked-tool` 包拒绝的工具名（设为 `[]` 放行）。 |
| `hooksDir` | `$DSH_HOME/dsh-policy-guard/hooks` | 热加载钩子清单目录，或设为 `false` 关闭。 |
| `allowPackagePublish` | `false` | 放行 `npm`/`pnpm`/`yarn` publish，其他上传发布规则仍生效。 |
| `protectedPaths` / `additionalProtectedPaths` | 内置列表 / `[]` | 替换 / 追加受保护路径模式。 |
| `allowedWriteRoots` | `[]` | 额外可写根；受保护模式仍优先。 |
| `allowTemp` | `true` | 允许写入平台临时目录。 |
| `gates` | `[]` | 额外维护门文件（`$DSH_HOME/MAINTENANCE` 始终有效）。 |
| `mcpReadOnlyPrefixes` / `mcpAllowedTools` | 只读前缀列表 / `[]` | MCP 只读前缀 / 显式放行通配模式。 |
| `scheduleReadOnlyTools` | `['schedule_list', 'schedule_view']` | 保持只读的计划任务工具名。 |
| `logPath` / `logAllowed` | `$DSH_HOME/dsh-policy-guard/audit.jsonl` / `false` | 审计日志路径（或 `false`）/ 是否也记录放行调用。 |

常用开关（`mode`、`blockedTools` 中的 `skill`、`allowPackagePublish` 和各策略包勾选）点击 **保存** 后立即热更新生效、无需重启守卫，面板同时展示最近拦截记录。桌面通知归属独立的 **提醒** 组件行，由该行右侧开关单独启停（其 `enabled` 配置也可设为 `false`）。

任一字段非法（含 `hooksDir` 中格式错误的文件）都会使工具调用以 `DSH_POLICY_GUARD_CONFIG` 被拒绝，直到修正配置或打开维护门。审计字段、默认保护模式、路径规则、通知和维护门细节见英文参考 [docs/reference.md](docs/reference.md)。

## 策略与事件钩子

钩子运行本地脚本并从 stdout 返回 JSON 决定。策略钩子（`pre-tool`）可收紧裁决（允许/询问/拒绝）；观察钩子（`agent-status`、`approval-request`、`user-questions-request`、`agent-created`、`agent-disposed`）只执行副作用，不阻塞事件。

完整的 stdin/stdout JSON 结构、退出码语义、事件负载和热加载钩子目录格式见英文参考 [docs/reference.md](docs/reference.md#custom-policy-hooks)。可运行示例见 `examples/policy.mjs`。

## 兼容性与限制

- 本插件是绊线，不是沙箱：DSH 文件沙箱、权限预设、审批和操作系统仍是权威边界。插件被禁用、卸载或加载失败时，所有检查都不生效。
- 命令匹配是启发式的，路径检查是词法的；混淆、符号链接和意外名称的写入工具可能漏检。
- 依赖 DSH 内部事件名和工具名（`tools/pre-execute`、`approval/request`、`pwsh`、`write`、`edit`、`apply_patch` 等），已在 DSH `0.4.0-alpha.1` 核对。启动自检只验证方法是否存在：若未来 DSH 改名事件或改变负载字段，需重新核对后再依赖本守卫。
- 钩子是拥有 Host 用户权限并继承 Host 环境的受信任本地代码。

## 许可证

MIT，见 [LICENSE](LICENSE)。

## 里程碑

| 状态 | 里程碑 |
|---|---|
| 已完成 | v0.4.0：移除 `engines.dsh` 版本锁定、守卫与提醒拆分为独立组件行、实时设置面板与最近拦截记录、启动接口自检、默认禁止 `skill`、规范包元数据与发布门禁 |
| 已完成 | v0.3.0：用户事件钩子、可热加载的钩子目录、可选 Windows 通知与观察钩子审计记录 |
| 已完成 | v0.2.0：内置策略包、MCP 与定时任务限制、路径与资产保护、自定义策略脚本、维护门、失败关闭与审计日志 |
| 进行中 | 无 |
| 待办 | 无 |

## 作者

- **作者**：yinlb (yinlb3@foxmail.com)

**最后更新**：2026-12-24

<h3><a href="README.md">English</a> | <strong>中文</strong></h3>
