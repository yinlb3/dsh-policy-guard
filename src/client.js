window.__ModuleLoader__.load({
  id: 'dsh-policy-guard',
  factory(require) {
    const NS_ID = 'dsh-policy-guard'
    const RPC_CHANNEL = '/dsh-policy-guard'

    const COPY = {
      en: {
        title: 'Guard settings',
        subtitle: 'Saved changes apply immediately without restarting. Hooks and other advanced fields stay in cordis.patch.yml.',
        mode: 'Policy mode',
        modeDeny: 'Deny matched calls (hard block)',
        modeAuto: 'Ask for approval when policy allows',
        notifyHint: 'Desktop notifications are a separate component row below; use its own switch to toggle them.',
        skill: 'Block the skill tool (skill loader)',
        publish: 'Allow package publishing (npm / pnpm / yarn publish; other uploads stay blocked)',
        packsTitle: 'Built-in policy packs (checked = enabled)',
        save: 'Save',
        saving: 'Saving...',
        discard: 'Discard changes',
        saved: 'Saved. Changes are now active.',
        saveFailed: 'Save was refused or the configuration changed elsewhere; drafts kept.',
        loading: 'Loading settings...',
        unavailable: 'Configuration form is not available in this profile yet.',
        recentTitle: 'Recent denials',
        refresh: 'Refresh',
        emptyRecent: 'No denials recorded in this run yet.',
        errorTitle: 'Guard panel failed to render',
      },
      zh: {
        title: '守卫设置',
        subtitle: '保存后立即热更新生效，不会重启守卫。钩子脚本等复杂字段仍在 cordis.patch.yml 中配置。',
        mode: '裁决模式',
        modeDeny: '直接拒绝命中规则（硬拦截）',
        modeAuto: '会话策略允许时请求批准',
        notifyHint: '桌面通知已拆为下方独立的提醒组件行，请用那一行右侧的开关单独启停。',
        skill: '禁止调用 skill 工具（加载技能）',
        publish: '允许包发布（放行 npm / pnpm / yarn publish，其他上传仍拦截）',
        packsTitle: '内置策略包（勾选启用）',
        save: '保存',
        saving: '保存中…',
        discard: '放弃更改',
        saved: '已保存，已即时生效。',
        saveFailed: '保存被拒绝，或配置已在其他位置修改；已保留你的草稿。',
        loading: '正在加载设置…',
        unavailable: '当前 profile 的配置表单暂不可用。',
        recentTitle: '最近拦截记录',
        refresh: '刷新',
        emptyRecent: '本次运行暂未记录到拦截。',
        errorTitle: '守卫面板渲染失败',
      },
    }

    const styles = {
      wrap: {
        display: 'flex', flexDirection: 'column', gap: '12px',
        padding: '14px 16px', margin: '10px 0', borderRadius: '10px',
        border: '1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.25))',
        color: 'var(--dsw-alias-label-primary, inherit)',
      },
      title: { margin: 0, fontSize: '15px', fontWeight: 600 },
      sub: {
        margin: 0, fontSize: '12px', lineHeight: 1.5,
        color: 'var(--dsw-alias-label-tertiary, #8a8f98)',
      },
      section: { margin: '4px 0 0', fontSize: '13px', fontWeight: 600 },
      row: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: '12px', fontSize: '13px',
      },
      checkRow: {
        display: 'flex', alignItems: 'center', gap: '8px',
        fontSize: '13px', cursor: 'pointer', padding: '3px 0',
      },
      grid: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
        columnGap: '16px', rowGap: '2px',
      },
      select: {
        minHeight: '32px', padding: '0 8px', borderRadius: '6px', font: 'inherit',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)',
        border: '1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.35))',
      },
      btnRow: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      btn: {
        minHeight: '32px', padding: '0 14px', borderRadius: '6px', cursor: 'pointer',
        font: 'inherit', border: '1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)',
      },
      primary: {
        minHeight: '32px', padding: '0 16px', borderRadius: '6px', cursor: 'pointer',
        font: 'inherit', border: 'none', fontWeight: 500,
        background: 'var(--dsw-alias-button-primary-bg, #247bbf)',
        color: 'var(--dsw-alias-button-primary-label, #ffffff)',
      },
      ok: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, #4c9a2a)' },
      err: { fontSize: '12px', color: 'var(--dsw-alias-status-danger, #d9534f)' },
      recentList: {
        display: 'flex', flexDirection: 'column', gap: '4px',
        maxHeight: '220px', overflowY: 'auto', fontSize: '12px',
      },
      recentItem: {
        padding: '6px 8px', borderRadius: '6px',
        background: 'var(--dsw-alias-bg-elevated, rgba(128,128,128,0.08))',
        lineHeight: 1.45, wordBreak: 'break-word',
      },
    }

    function formatTime(iso) {
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return String(iso || '')
      return d.toLocaleTimeString()
    }

    function buildDraft(value, packs, disabledList) {
      const blocked = Array.isArray(value?.blockedTools) ? value.blockedTools : []
      const enabledMap = {}
      for (const p of packs) enabledMap[p.id] = !disabledList.includes(p.id)
      return {
        mode: value?.mode === 'auto' ? 'auto' : 'deny',
        skillBlocked: blocked.some((tool) => String(tool).toLowerCase() === 'skill'),
        allowPackagePublish: Boolean(value?.allowPackagePublish),
        enabledMap,
      }
    }

    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false, message: '' }
      }
      static getDerivedStateFromError(error) {
        return { failed: true, message: String(error?.message ?? error) }
      }
      render() {
        if (this.state.failed) {
          return h('div', { style: styles.wrap },
            h('p', { style: styles.err }, `${this.props.errorText}: ${this.state.message}`))
        }
        return this.props.children
      }
    }

    function createPanel(ctx) {
      function SettingsPanel() {
        const locale = ctx.locale?.getLocale?.()
        const locId = String(
          locale?.active ?? locale?.id ?? globalThis.navigator?.language ?? 'en',
        )
        const t = locId.toLowerCase().startsWith('zh') ? COPY.zh : COPY.en

        const [localeTick, setLocaleTick] = useState(0)
        useEffect(() => {
          if (typeof ctx.locale?.subscribe !== 'function') return undefined
          return ctx.locale.subscribe(() => setLocaleTick((n) => n + 1))
        }, [])

        const [entryIds, setEntryIds] = useState([])
        const [entryId, setEntryId] = useState(null)
        const [packs, setPacks] = useState([])
        const [recent, setRecent] = useState([])
        const [loadError, setLoadError] = useState('')

        const connection = useMemo(() => ctx.get?.('connection'), [])
        const callRpc = useCallback(async () => {
          if (!connection?.rpc?.call) throw new Error('connection RPC unavailable')
          return connection.rpc.call(RPC_CHANNEL, 'info', {})
        }, [connection])

        const refreshInfo = useCallback(async () => {
          try {
            const res = await callRpc()
            if (res?.ok) {
              const value = res.value || {}
              const ids = Array.isArray(value.entryIds) && value.entryIds.length > 0
                ? value.entryIds
                : [NS_ID]
              setEntryIds(ids)
              setEntryId((prev) => (prev && ids.includes(prev) ? prev : ids[0]))
              if (Array.isArray(value.packs)) setPacks(value.packs)
              if (Array.isArray(value.recent)) setRecent(value.recent)
              setLoadError('')
            } else {
              setLoadError(res?.error?.message || 'RPC failed')
            }
          } catch (err) {
            setLoadError(err instanceof Error ? err.message : String(err))
          }
        }, [callRpc])

        useEffect(() => {
          void refreshInfo()
          const timer = setInterval(() => { void refreshInfo() }, 5000)
          return () => clearInterval(timer)
        }, [refreshInfo])

        const scope = useMemo(() => {
          if (!entryId) return null
          try {
            return ctx.configForms.get(entryId)
          } catch {
            return null
          }
        }, [entryId])

        const [snapshot, setSnapshot] = useState(() => scope?.getSnapshot())
        const [draft, setDraft] = useState(null)
        const [dirty, setDirty] = useState(false)
        const [saving, setSaving] = useState(false)
        const [notice, setNotice] = useState('')

        useEffect(() => {
          if (!scope) return undefined
          setSnapshot(scope.getSnapshot())
          return scope.subscribe(() => setSnapshot(scope.getSnapshot()))
        }, [scope])

        useEffect(() => {
          if (snapshot?.status !== 'unavailable' || !entryId) return
          const idx = entryIds.indexOf(entryId)
          if (idx >= 0 && idx + 1 < entryIds.length) {
            setDirty(false)
            setEntryId(entryIds[idx + 1])
          }
        }, [snapshot, entryId, entryIds])

        const disabledList = Array.isArray(snapshot?.value?.disabledPacks)
          ? snapshot.value.disabledPacks
          : []

        useEffect(() => {
          if (!dirty && snapshot?.status === 'ready' && snapshot.value) {
            const list = Array.isArray(snapshot.value.disabledPacks)
              ? snapshot.value.disabledPacks
              : []
            setDraft(buildDraft(snapshot.value, packs, list))
          }
        }, [snapshot, packs, dirty])

        const edit = (patch) => {
          setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
          setDirty(true)
          setNotice('')
        }

        const save = async () => {
          if (!scope || !draft || !snapshot || saving) return
          setSaving(true)
          setNotice('')
          try {
            const currentBlocked = Array.isArray(snapshot.value?.blockedTools)
              ? snapshot.value.blockedTools
              : []
            const nextBlocked = currentBlocked.filter(
              (tool) => String(tool).toLowerCase() !== 'skill',
            )
            if (draft.skillBlocked) nextBlocked.push('skill')

            const knownIds = new Set(packs.map((p) => p.id))
            const preservedDisabled = disabledList.filter((id) => !knownIds.has(id))
            const nextDisabled = [...preservedDisabled]
            for (const p of packs) {
              if (!draft.enabledMap?.[p.id]) nextDisabled.push(p.id)
            }

            const ops = [
              { op: 'set', path: ['mode'], value: draft.mode },
              { op: 'set', path: ['allowPackagePublish'], value: draft.allowPackagePublish },
              { op: 'set', path: ['blockedTools'], value: nextBlocked },
              { op: 'set', path: ['disabledPacks'], value: nextDisabled },
            ]
            const ok = await scope.mutate(ops, snapshot.revision)
            setDirty(false)
            setNotice(ok ? t.saved : t.saveFailed)
          } catch {
            setNotice(t.saveFailed)
          } finally {
            setSaving(false)
          }
        }

        if (loadError && !scope) {
          return h('div', { style: styles.wrap }, h('p', { style: styles.err }, loadError))
        }
        if (!draft || !snapshot || snapshot.status === 'loading') {
          return h('div', { style: styles.wrap }, h('p', { style: styles.sub }, t.loading))
        }
        if (snapshot.status !== 'ready') {
          return h('div', { style: styles.wrap },
            h('h3', { style: styles.title }, t.title),
            h('p', { style: styles.sub }, t.unavailable))
        }

        const checkboxProps = {
          type: 'checkbox',
          style: { accentColor: '#247bbf' },
        }
        const settingsRows = [
          h('h3', { key: 'title', style: styles.title }, t.title),
          h('p', { key: 'sub', style: styles.sub }, t.subtitle),
          h('div', { key: 'mode', style: styles.row },
            h('span', null, t.mode),
            h('select', {
              value: draft.mode,
              style: styles.select,
              onChange: (e) => edit({ mode: e.target.value }),
            },
              h('option', { value: 'deny' }, t.modeDeny),
              h('option', { value: 'auto' }, t.modeAuto))),
          h('p', { key: 'nhint', style: styles.sub }, t.notifyHint),
          h('label', { key: 'skill', style: styles.checkRow },
            h('input', {
              ...checkboxProps,
              checked: draft.skillBlocked,
              onChange: (e) => edit({ skillBlocked: e.target.checked }),
            }), t.skill),
          h('label', { key: 'pub', style: styles.checkRow },
            h('input', {
              ...checkboxProps,
              checked: draft.allowPackagePublish,
              onChange: (e) => edit({ allowPackagePublish: e.target.checked }),
            }), t.publish),
          h('div', { key: 'pt', style: styles.section }, t.packsTitle),
          h('div', { key: 'grid', style: styles.grid },
            packs.map((p) => h('label', { key: p.id, style: styles.checkRow },
              h('input', {
                ...checkboxProps,
                checked: Boolean(draft.enabledMap?.[p.id]),
                onChange: () => edit({
                  enabledMap: {
                    ...draft.enabledMap,
                    [p.id]: !draft.enabledMap?.[p.id],
                  },
                }),
              }), `${p.labelZh || p.id} (${p.id})`))),
          h('div', { key: 'btns', style: styles.btnRow },
            h('button', {
              type: 'button',
              style: {
                ...styles.primary,
                opacity: !dirty || saving || !snapshot.writable ? 0.55 : 1,
              },
              disabled: !dirty || saving || !snapshot.writable,
              onClick: () => { void save() },
            }, saving ? t.saving : t.save),
            h('button', {
              type: 'button',
              style: styles.btn,
              disabled: !dirty || saving,
              onClick: () => {
                setDraft(buildDraft(snapshot.value, packs, disabledList))
                setDirty(false)
              },
            }, t.discard),
            notice ? h('span', {
              style: notice === t.saved ? styles.ok : styles.err,
            }, notice) : null),
        ]

        const recentRows = [
          h('div', { key: 'rh', style: styles.row },
            h('span', { style: styles.section }, t.recentTitle),
            h('button', {
              type: 'button',
              style: styles.btn,
              onClick: () => { void refreshInfo() },
            }, t.refresh)),
          recent.length === 0
            ? h('p', { key: 'empty', style: styles.sub }, t.emptyRecent)
            : h('div', { key: 'list', style: styles.recentList },
              recent.map((item, i) => h('div', {
                key: `${item.time}-${i}`,
                style: styles.recentItem,
              }, `[${formatTime(item.time)}] ${item.tool ?? ''} · ${item.pack ?? item.layer ?? ''} — ${item.reason ?? ''}`))),
        ]

        return h('div', { style: styles.wrap }, [...settingsRows, ...recentRows])
      }

      return function PanelRoot(props) {
        if (props?.view === 'summary') {
          return h('span', { style: styles.sub }, 'Guard settings')
        }
        return h(Boundary, { errorText: COPY.zh.errorTitle }, h(SettingsPanel))
      }
    }

    return {
      inject: ['slots', 'configForms', 'locale'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () => (
          ctx.slots.register({
            name: 'plugins.bundle.config',
            key: NS_ID,
          }, createPanel(ctx))
        ))
      },
    }
  },
})
