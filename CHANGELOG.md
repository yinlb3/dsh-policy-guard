# Changelog

All notable changes to `dsh-policy-guard` are documented in this file. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) principles.

## [0.4.0] - 2026-12-24

### Added

- Split guard and desktop notifications into two independently toggleable component rows: `policy-guard` (interception, hooks, settings panel, and recent denials) and `policy-guard-notify` (desktop toasts only).
- Settings panel on the bundle detail page (**Plugins → Guard and notifications → Settings**) with Save/Discard and hot-updating `.volatile()` fields (`mode`, `allowPackagePublish`, `blockedTools`, `disabledPacks`) plus a recent denials view.
- `allowPackagePublish` switch to allow `npm`/`pnpm`/`yarn publish` without relaxing other upload protections.
- `blocked-tool` policy pack (`blockedTools`, default `['skill']`) blocking the `skill` tool by default, and a startup check that fails loudly if required runtime methods (`ctx.tools.guard`, `ctx.on`, `ctx.effect`, `ctx.get`) are missing.

### Changed

- Removed `engines.dsh` version pinning so DSH upgrades do not disable the plugin on version metadata alone. Interfaces were verified against DSH `0.4.0-alpha.1`.
- Reorganized runtime modules into `src/` (`src/policy/` and `src/hooks/`) with a thin entry and `src/client.js` panel module; package exports point to `src/`.
- Normalized `package.json` author metadata, added `./package.json` and subpath exports, declared `@deepseek-ai/schemastery` runtime dependency and `package-lock.json`, and added `prepublishOnly` test gate.

### Compatibility notes

- Requires Node.js 20+ and a DSH runtime providing `tools.guard`, `tools/pre-execute`, and the internal event names listed in `docs/reference.md`.
- Removing `engines.dsh` means DSH will not pre-block future incompatible host releases by version range; startup method checks and runtime smoke tests are the recommended verification after DSH upgrades.
