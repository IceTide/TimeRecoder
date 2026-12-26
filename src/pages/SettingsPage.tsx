import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Activity, BookOpen, Database, Download, ExternalLink, FolderOpen, Info, Keyboard, Moon, Palette,
  Plus, RotateCcw, ShieldCheck, SlidersHorizontal, Sun, Timer, Trash2, Upload, Volume2,
} from 'lucide-react'
import EmptyState from '../components/EmptyState'
import Modal from '../components/Modal'
import ObsidianSettings from '../components/ObsidianSettings'
import appIcon from '../assets/app-icon.png'
import { exportBackup, flushDiskDbSync, importBackup, validateBackup } from '../db/database'
import { APP_FALLBACK_VERSION } from '../domain/changelog'
import { DEFAULT_AUTO_RULES, makeRuleId } from '../domain/classify'
import { blockRuleKey } from '../domain/focusGuard'
import { learnedRuleKey, learnRules } from '../domain/smartClassify'
import { entriesToCsv } from '../domain/analytics'
import { exportReport } from '../domain/reportExport'
import { playCompletionChime } from '../domain/chime'
import {
  applyGlassOpacityToDom,
  DEFAULT_FLOATING_OPACITY,
  DEFAULT_FLOATING_SCALE,
  DEFAULT_GLASS_OPACITY,
  MAX_FLOATING_OPACITY,
  MAX_FLOATING_SCALE,
  MAX_GLASS_OPACITY,
  MIN_FLOATING_OPACITY,
  MIN_FLOATING_SCALE,
  MIN_GLASS_OPACITY,
} from '../domain/glass'
import { CATEGORY_LABEL, CATEGORY_LIST } from '../domain/time'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import type { AccentPreset, BlockRule, ClassifyRule, SettingsSection, StorageInfo, TimeCategory } from '../types'

const GITHUB_REPO_URL = 'https://github.com/IceTide/TimeRecoder'

const SECTIONS: { id: SettingsSection; label: string; icon: typeof Palette }[] = [
  { id: 'appearance', label: '外观与主题', icon: Palette },
  { id: 'focus', label: '专注与守护', icon: Timer },
  { id: 'tracking', label: '自动活动追踪', icon: Activity },
  { id: 'smart', label: '智能归类学习', icon: SlidersHorizontal },
  { id: 'obsidian', label: 'Obsidian 集成', icon: BookOpen },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'data', label: '数据与备份', icon: Database },
  { id: 'about', label: '关于', icon: Info },
]

const ACCENTS: { id: AccentPreset; label: string; swatch: string }[] = [
  { id: 'indigo', label: '静谧晴蓝', swatch: '#4C7BAE' },
  { id: 'mist', label: '浅空淡蓝', swatch: '#84A8CB' },
  { id: 'cyan', label: '冰川青蓝', swatch: '#4E8E9D' },
  { id: 'emerald', label: '森屿青绿', swatch: '#508F6B' },
  { id: 'amber', label: '暖阳琥珀', swatch: '#B58750' },
]

export default function SettingsPage() {
  const settings = useStore((s) => s.settings)
  const autoCurrent = useStore((s) => s.autoCurrent)
  const autoIdle = useStore((s) => s.autoIdle)
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const entries = useStore((s) => s.entries)
  const projects = useStore((s) => s.projects)
  const tasks = useStore((s) => s.tasks)
  const classifyCorrections = useStore((s) => s.classifyCorrections)
  const dismissedRuleKeys = useStore((s) => s.dismissedRuleKeys)

  const updateSettings = useStore((s) => s.updateSettings)
  const adoptLearnedRule = useStore((s) => s.adoptLearnedRule)
  const dismissLearnedRule = useStore((s) => s.dismissLearnedRule)
  const loadAll = useStore((s) => s.loadAll)
  const seedDemoData = useStore((s) => s.seedDemoData)
  const resetAllData = useStore((s) => s.resetAllData)

  const route = useUIStore((s) => s.route)
  const setSettingsSection = useUIStore((s) => s.setSettingsSection)
  const toggleFloating = useUIStore((s) => s.toggleFloating)
  const section: SettingsSection = route.type === 'settings' && route.section ? route.section : 'appearance'

  const [version, setVersion] = useState(APP_FALLBACK_VERSION)
  const [newPreset, setNewPreset] = useState('')
  const [newRuleKw, setNewRuleKw] = useState('')
  const [newRuleCat, setNewRuleCat] = useState<TimeCategory>('focus')
  const [newRuleScope, setNewRuleScope] = useState<'app' | 'title' | 'both'>('both')
  const [newBlockKw, setNewBlockKw] = useState('')
  const [newBlockScope, setNewBlockScope] = useState<BlockRule['scope']>('title')
  const [confirmReset, setConfirmReset] = useState(false)
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null)
  const [migratingStorage, setMigratingStorage] = useState(false)
  const [glassOpacityDraft, setGlassOpacityDraft] = useState(settings.glassOpacity)
  const glassOpacityTimerRef = useRef<number | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const isTauri = Boolean(window.electronAPI?.isTauri)
  const isWin = /win/i.test(navigator.platform || navigator.userAgent)

  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 })
  }, [section])

  useEffect(() => {
    setGlassOpacityDraft(settings.glassOpacity)
  }, [settings.glassOpacity])

  useEffect(() => () => {
    if (glassOpacityTimerRef.current !== null) {
      window.clearTimeout(glassOpacityTimerRef.current)
    }
  }, [])

  const previewGlassOpacity = (val: number) => {
    setGlassOpacityDraft(val)
    applyGlassOpacityToDom(val)
    if (glassOpacityTimerRef.current !== null) {
      window.clearTimeout(glassOpacityTimerRef.current)
    }
    glassOpacityTimerRef.current = window.setTimeout(() => {
      glassOpacityTimerRef.current = null
      void updateSettings({ glassOpacity: val })
    }, 140)
  }

  const commitGlassOpacity = (val: number) => {
    if (glassOpacityTimerRef.current !== null) {
      window.clearTimeout(glassOpacityTimerRef.current)
      glassOpacityTimerRef.current = null
    }
    setGlassOpacityDraft(val)
    applyGlassOpacityToDom(val)
    void updateSettings({ glassOpacity: val })
  }

  useEffect(() => {
    window.electronAPI?.getVersion?.().then((v) => { if (v) setVersion(v) })
  }, [])

  useEffect(() => {
    if (!isTauri || section !== 'data') return
    window.electronAPI?.storageGetInfo?.().then((info) => setStorageInfo(info)).catch(() => { /* ignore */ })
  }, [isTauri, section, entries.length, tasks.length, projects.length])

  const fmtBytes = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
    if (bytes < 1024 * 1024) return `${Math.max(0.1, bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  const doMigrateStorage = async (resetToDefault = false) => {
    const api = window.electronAPI
    if (!api?.storageMigrate || migratingStorage) return
    let targetDir = ''
    if (!resetToDefault) {
      const picked = await api.pickFolder?.('选择 TimeRecoder 数据存储文件夹')
      if (!picked) return
      targetDir = picked
    }
    setMigratingStorage(true)
    try {
      await flushDiskDbSync()
      const res = await api.storageMigrate(targetDir)
      setStorageInfo(res.info)
      showToast(
        resetToDefault ? `数据已迁回默认位置` : `数据已自动迁移至 ${res.newDir}`,
        { variant: 'success', durationMs: 6000 },
      )
    } catch (err) {
      showToast(
        `迁移失败：${err instanceof Error ? err.message : String(err)}`,
        { variant: 'danger', durationMs: 7000 },
      )
    } finally {
      setMigratingStorage(false)
    }
  }

  const suggestions = useMemo(() => {
    const handled = new Set(dismissedRuleKeys)
    return learnRules(classifyCorrections).filter((rule) => {
      if (handled.has(learnedRuleKey(rule.keyword, rule.scope))) return false
      return !settings.autoRules.some(
        (existing) => (existing.scope ?? 'both') === rule.scope && existing.keyword.trim().toLowerCase() === rule.keyword.toLowerCase(),
      )
    })
  }, [classifyCorrections, dismissedRuleKeys, settings.autoRules])

  const addPreset = async () => {
    const n = Math.round(Number(newPreset))
    if (!Number.isFinite(n) || n < 1 || n > 240) return
    if (settings.focusPresets.includes(n)) { setNewPreset(''); return }
    const next = [...settings.focusPresets, n].sort((a, b) => a - b).slice(0, 6)
    await updateSettings({ focusPresets: next })
    setNewPreset('')
  }

  const addAutoRule = async () => {
    const kw = newRuleKw.trim()
    if (!kw) return
    const next: ClassifyRule[] = [
      ...settings.autoRules,
      { id: makeRuleId(), keyword: kw, category: newRuleCat, scope: newRuleScope, enabled: true },
    ]
    await updateSettings({ autoRules: next })
    setNewRuleKw('')
    showToast('已添加归类规则', { variant: 'success' })
  }

  const addBlockRule = async () => {
    const kw = newBlockKw.trim()
    if (!kw) return
    const rule: BlockRule = { keyword: kw, scope: newBlockScope, enabled: true }
    if (settings.focusGuardRules.some((r) => blockRuleKey(r) === blockRuleKey(rule))) {
      showToast('该屏蔽规则已存在', { variant: 'warning' })
      return
    }
    await updateSettings({ focusGuardRules: [...settings.focusGuardRules, rule] })
    setNewBlockKw('')
  }

  const doExportJson = async () => {
    const data = await exportBackup()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `timerecoder-backup-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast('JSON 备份已导出', { variant: 'success' })
  }

  const doImportJson = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text())
      if (!validateBackup(parsed)) {
        showToast('不是有效的 TimeRecoder 备份文件', { variant: 'danger' })
        return
      }
      await importBackup(parsed)
      await flushDiskDbSync()
      await loadAll()
      showToast('数据已成功恢复', { variant: 'success' })
    } catch {
      showToast('文件解析失败或备份已损坏', { variant: 'danger' })
    }
  }

  const openExternalUrl = (url: string) => {
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(url).catch(() => {
        window.open(url, '_blank', 'noopener,noreferrer')
      })
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  return (
    <div className="page-container settings-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-desc">所有偏好实时自动保存，数据仅保留在本机</p>
        </div>
      </div>

      <div className="settings-layout">
        <nav className="card settings-nav" aria-label="设置分组">
          {SECTIONS.map((s) => {
            const Icon = s.icon
            return (
              <button
                key={s.id}
                className={`settings-nav-btn ${section === s.id ? 'active' : ''}`}
                onClick={() => setSettingsSection(s.id)}
              >
                <Icon size={15} />
                <span>{s.label}</span>
              </button>
            )
          })}
        </nav>

        <div ref={panelRef} className="settings-panel">
          {section === 'appearance' && (
            <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div>
                <div className="card-title">主题模式</div>
                <div className="card-sub">深色适合长时间专注，浅色适合明亮办公环境</div>
                <div className="theme-cards" style={{ marginTop: 12 }}>
                  <button
                    className={`theme-card ${settings.theme === 'dark' ? 'active' : ''}`}
                    onClick={() => void updateSettings({ theme: 'dark' })}
                  >
                    <Moon size={18} />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>深色模式</div>
                      <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>纯中性石墨毛玻璃 · 暮色自然光影</div>
                    </div>
                  </button>
                  <button
                    className={`theme-card ${settings.theme === 'light' ? 'active' : ''}`}
                    onClick={() => void updateSettings({ theme: 'light' })}
                  >
                    <Sun size={18} />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>浅色模式</div>
                      <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>纯白无色毛玻璃 · 晨雾日光折射</div>
                    </div>
                  </button>
                </div>
              </div>

              <div>
                <div className="card-title">强调色</div>
                <div className="card-sub">用于进度指示、聚焦强调与当前激活态</div>
                <div className="accent-grid" style={{ marginTop: 12 }}>
                  {ACCENTS.map((a) => (
                    <button
                      key={a.id}
                      className={`accent-swatch ${settings.accent === a.id ? 'active' : ''}`}
                      onClick={() => void updateSettings({ accent: a.id })}
                    >
                      <span className="accent-dot" style={{ background: a.swatch }} />
                      <span>{a.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">互动微光粒子与液态光影</div>
                  <div className="setting-row-desc">开启鼠标互动光学微尘、点击水波涟漪与玻璃镜面追光，专注中自动放缓</div>
                </div>
                <button
                  className={`switch ${settings.enableParticles ? 'on' : ''}`}
                  aria-label="切换互动微光粒子与液态光影"
                  onClick={() => void updateSettings({ enableParticles: !settings.enableParticles })}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">磨砂玻璃模糊强度</div>
                  <div className="setting-row-desc">深度毛玻璃呈现更柔和的光学折射，标准强度更省 GPU</div>
                </div>
                <div className="segmented">
                  <button
                    className={settings.glassIntensity === 'standard' ? 'active' : ''}
                    onClick={() => void updateSettings({ glassIntensity: 'standard' })}
                  >
                    标准
                  </button>
                  <button
                    className={settings.glassIntensity === 'high' ? 'active' : ''}
                    onClick={() => void updateSettings({ glassIntensity: 'high' })}
                  >
                    深度毛玻璃
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">毛玻璃透明度</div>
                  <div className="setting-row-desc">调节卡片、侧边栏与悬浮窗的玻璃不透明度，左侧更通透、右侧更厚实</div>
                </div>
                <div className="glass-opacity-control">
                  <span className="glass-opacity-edge">通透</span>
                  <input
                    type="range"
                    className="glass-opacity-slider"
                    min={MIN_GLASS_OPACITY}
                    max={MAX_GLASS_OPACITY}
                    step={1}
                    value={glassOpacityDraft}
                    aria-label="毛玻璃透明度"
                    style={{
                      '--vol-pct': `${((glassOpacityDraft - MIN_GLASS_OPACITY) / (MAX_GLASS_OPACITY - MIN_GLASS_OPACITY)) * 100}%`,
                    } as CSSProperties}
                    onChange={(e) => previewGlassOpacity(Number(e.target.value))}
                    onPointerUp={(e) => commitGlassOpacity(Number((e.target as HTMLInputElement).value))}
                    onKeyUp={(e) => commitGlassOpacity(Number((e.target as HTMLInputElement).value))}
                    onBlur={(e) => commitGlassOpacity(Number(e.target.value))}
                  />
                  <span className="glass-opacity-edge">厚实</span>
                  <span className="glass-opacity-val tabular">{glassOpacityDraft}%</span>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={glassOpacityDraft === DEFAULT_GLASS_OPACITY}
                    onClick={() => commitGlassOpacity(DEFAULT_GLASS_OPACITY)}
                  >
                    重置
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">桌面悬浮窗样式</div>
                  <div className="setting-row-desc">极简置顶计时胶囊：实时环绕进度边，点击展开快捷控制菜单，拖拽自由定位</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="segmented compact">
                    {([
                      ['timer', '专注计时'],
                      ['work-hours', '今日工时'],
                      ['expanded', '双显扩展'],
                      ['minimal', '极简'],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        className={settings.floatingWidgetStyle === id ? 'active' : ''}
                        onClick={() => void updateSettings({ floatingWidgetStyle: id })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button className="btn ghost sm" onClick={() => void toggleFloating()}>
                    切换悬浮窗
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">悬浮窗透明度</div>
                  <div className="setting-row-desc">独立调节桌面悬浮窗背景不透明度（不影响主窗口），实时同步生效</div>
                </div>
                <div className="glass-opacity-control">
                  <span className="glass-opacity-edge">通透</span>
                  <input
                    type="range"
                    className="glass-opacity-slider"
                    min={MIN_FLOATING_OPACITY}
                    max={MAX_FLOATING_OPACITY}
                    step={1}
                    aria-label="悬浮窗透明度"
                    value={settings.floatingOpacity}
                    style={{
                      '--slider-pct': `${Math.round(((settings.floatingOpacity - MIN_FLOATING_OPACITY) / (MAX_FLOATING_OPACITY - MIN_FLOATING_OPACITY)) * 100)}%`,
                    } as CSSProperties}
                    onChange={(e) => void updateSettings({ floatingOpacity: Number(e.target.value) })}
                  />
                  <span className="glass-opacity-edge">实色</span>
                  <span className="glass-opacity-val tabular">{settings.floatingOpacity}%</span>
                  {settings.floatingOpacity !== DEFAULT_FLOATING_OPACITY && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => void updateSettings({ floatingOpacity: DEFAULT_FLOATING_OPACITY })}
                    >
                      重置
                    </button>
                  )}
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">悬浮窗大小</div>
                  <div className="setting-row-desc">按比例缩放悬浮窗胶囊、菜单与待办/日程卡片，文字与图标矢量清晰渲染</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <div className="segmented compact">
                    {([
                      [85, '小'],
                      [100, '标准'],
                      [120, '大'],
                    ] as const).map(([val, label]) => (
                      <button
                        key={val}
                        className={settings.floatingScale === val ? 'active' : ''}
                        onClick={() => void updateSettings({ floatingScale: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="glass-opacity-control">
                    <input
                      type="range"
                      className="glass-opacity-slider"
                      style={{
                        width: 112,
                        '--slider-pct': `${Math.round(((settings.floatingScale - MIN_FLOATING_SCALE) / (MAX_FLOATING_SCALE - MIN_FLOATING_SCALE)) * 100)}%`,
                      } as CSSProperties}
                      min={MIN_FLOATING_SCALE}
                      max={MAX_FLOATING_SCALE}
                      step={5}
                      aria-label="悬浮窗大小缩放"
                      value={settings.floatingScale}
                      onChange={(e) => void updateSettings({ floatingScale: Number(e.target.value) })}
                    />
                    <span className="glass-opacity-val tabular">{settings.floatingScale}%</span>
                    {settings.floatingScale !== DEFAULT_FLOATING_SCALE && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => void updateSettings({ floatingScale: DEFAULT_FLOATING_SCALE })}
                      >
                        重置
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">锁定悬浮窗（鼠标穿透）</div>
                  <div className="setting-row-desc">开启后悬浮窗完全穿透鼠标点击与滚轮，不影响操作下方其他应用；按 Ctrl+Shift+L、右键托盘图标或在专注页顶部可随时解锁</div>
                </div>
                <button
                  className={`switch ${settings.floatingLocked ? 'on' : ''}`}
                  aria-label="切换锁定悬浮窗（鼠标穿透）"
                  onClick={() => void updateSettings({ floatingLocked: !settings.floatingLocked })}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">自动收起（悬停展开）</div>
                  <div className="setting-row-desc">平时自动收起为 44px 极简圆徽，鼠标悬停时自动展开完整胶囊并支持直接拖动</div>
                </div>
                <button
                  className={`switch ${settings.floatingAutoHide ? 'on' : ''}`}
                  aria-label="切换自动收起（悬停展开）"
                  onClick={() => void updateSettings({ floatingAutoHide: !settings.floatingAutoHide })}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">悬浮窗显示待办清单</div>
                  <div className="setting-row-desc">在桌面悬浮窗下方常驻显示未完成 TODO，支持一键勾选完成、并行加入与快速开启专注</div>
                </div>
                <button
                  className={`switch ${settings.floatingShowTodos ? 'on' : ''}`}
                  aria-label="切换悬浮窗显示待办清单"
                  onClick={() => void updateSettings({ floatingShowTodos: !settings.floatingShowTodos })}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">悬浮窗显示今日日程</div>
                  <div className="setting-row-desc">在桌面悬浮窗下方可选展示今日时间线日程，支持一键按计划时长专注或休息</div>
                </div>
                <button
                  className={`switch ${settings.floatingShowSchedule ? 'on' : ''}`}
                  aria-label="切换悬浮窗显示今日日程"
                  onClick={() => void updateSettings({ floatingShowSchedule: !settings.floatingShowSchedule })}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-row-title">客户报告货币符号</div>
                  <div className="setting-row-desc">用于按小时费率核算预计费用</div>
                </div>
                <input
                  className="input sm"
                  style={{ width: 80, textAlign: 'center' }}
                  value={settings.currencySymbol}
                  onChange={(e) => void updateSettings({ currencySymbol: e.target.value })}
                />
              </div>
            </div>
          )}

          {section === 'focus' && (
            <>
              <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <div className="card-title">专注预设时长</div>
                  <div className="card-sub">点击标签可移除，最多保留 6 个常用时长</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12, alignItems: 'center' }}>
                    {settings.focusPresets.map((m) => (
                      <button
                        key={m}
                        className="chip active"
                        title="点击移除"
                        onClick={() => {
                          if (settings.focusPresets.length <= 1) return
                          void updateSettings({ focusPresets: settings.focusPresets.filter((x) => x !== m) })
                        }}
                      >
                        {m} 分钟 {settings.focusPresets.length > 1 ? '×' : ''}
                      </button>
                    ))}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        className="input sm"
                        style={{ width: 86 }}
                        type="number"
                        min="1"
                        max="240"
                        placeholder="新增(分)"
                        value={newPreset}
                        onChange={(e) => setNewPreset(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void addPreset() }}
                      />
                      <button className="btn ghost sm" onClick={() => void addPreset()}><Plus size={14} /></button>
                    </div>
                  </div>
                </div>

                <div className="field-row-3">
                  <div className="field">
                    <label>每日专注目标(分)</label>
                    <input className="input sm" type="number" min="10" max="1440" value={settings.dailyFocusGoalMin}
                      onChange={(e) => void updateSettings({ dailyFocusGoalMin: Number(e.target.value) })} />
                  </div>
                  <div className="field">
                    <label>短休息(分)</label>
                    <input className="input sm" type="number" min="1" max="60" value={settings.shortBreakMin}
                      onChange={(e) => void updateSettings({ shortBreakMin: Number(e.target.value) })} />
                  </div>
                  <div className="field">
                    <label>长休息(分)</label>
                    <input className="input sm" type="number" min="5" max="90" value={settings.longBreakMin}
                      onChange={(e) => void updateSettings({ longBreakMin: Number(e.target.value) })} />
                  </div>
                </div>

                <div className="field-row">
                  <div className="field">
                    <label>每几轮后进入长休息</label>
                    <input className="input sm" type="number" min="2" max="10" value={settings.longBreakEvery}
                      onChange={(e) => void updateSettings({ longBreakEvery: Number(e.target.value) })} />
                  </div>
                  <div className="field">
                    <label>久坐提醒间隔(分)</label>
                    <input className="input sm" type="number" min="10" max="180" value={settings.breakReminderMin}
                      onChange={(e) => void updateSettings({ breakReminderMin: Number(e.target.value) })} />
                  </div>
                </div>

                <div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">完成提示音</div>
                      <div className="setting-row-desc">Web Audio 柔和泛音钟声，无需音频文件</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button className="btn ghost sm" onClick={() => playCompletionChime('focus')}>
                        <Volume2 size={13} />试听
                      </button>
                      <button
                        className={`switch ${settings.playCompletionSound ? 'on' : ''}`}
                        onClick={() => void updateSettings({ playCompletionSound: !settings.playCompletionSound })}
                      >
                        <span className="switch-knob" />
                      </button>
                    </div>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">专注完成后自动完成任务</div>
                      <div className="setting-row-desc">关闭时会在完成后提供一键「标记任务完成」按钮</div>
                    </div>
                    <button
                      className={`switch ${settings.autoCompleteTaskOnFocus ? 'on' : ''}`}
                      onClick={() => void updateSettings({ autoCompleteTaskOnFocus: !settings.autoCompleteTaskOnFocus })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">持续专注循环模式</div>
                      <div className="setting-row-desc">开启后形成「专注 → 休息 → 专注」持续循环：专注结束前 1 分钟自动询问是否延时，每次进入休息或下一轮专注均需手动确认</div>
                    </div>
                    <button
                      className={`switch ${settings.continuousMode ? 'on' : ''}`}
                      aria-label="切换持续专注循环模式"
                      onClick={() => void updateSettings({ continuousMode: !settings.continuousMode })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">专注结束后自动进入休息</div>
                      <div className="setting-row-desc">
                        {settings.continuousMode
                          ? '当前已开启「持续专注循环模式」，进入休息将改为手动确认'
                          : '番茄钟正常到点后自动开始短休或长休倒计时'}
                      </div>
                    </div>
                    <button
                      className={`switch ${settings.autoStartBreak ? 'on' : ''}`}
                      onClick={() => void updateSettings({ autoStartBreak: !settings.autoStartBreak })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">开始专注时自动显示桌面悬浮窗</div>
                      <div className="setting-row-desc">点击开始专注后自动浮出置顶计时胶囊，不抢占输入焦点；可随时在悬浮窗菜单中关闭</div>
                    </div>
                    <button
                      className={`switch ${settings.autoShowFloatingOnFocus ? 'on' : ''}`}
                      onClick={() => void updateSettings({ autoShowFloatingOnFocus: !settings.autoShowFloatingOnFocus })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">开始专注时自动暂停媒体</div>
                      <div className="setting-row-desc">开始专注时自动暂停正在播放的系统音乐或视频，结束专注后保持暂停（不自动恢复）</div>
                    </div>
                    <button
                      className={`switch ${settings.autoPauseMediaOnFocus ? 'on' : ''}`}
                      onClick={() => void updateSettings({ autoPauseMediaOnFocus: !settings.autoPauseMediaOnFocus })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">日程到点提醒</div>
                      <div className="setting-row-desc">日程开始时推送轻量通知与一键专注操作条，不打断当前进行中的专注</div>
                    </div>
                    <button
                      className={`switch ${settings.scheduleReminderEnabled ? 'on' : ''}`}
                      onClick={() => void updateSettings({ scheduleReminderEnabled: !settings.scheduleReminderEnabled })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                  <div className="setting-row">
                    <div>
                      <div className="setting-row-title">任务日程到点自动开始专注</div>
                      <div className="setting-row-desc">仅对「任务」类型日程生效；当前空闲且未离座时自动开始，10 秒内可一键撤销</div>
                    </div>
                    <button
                      className={`switch ${settings.autoStartScheduleFocus ? 'on' : ''}`}
                      onClick={() => void updateSettings({ autoStartScheduleFocus: !settings.autoStartScheduleFocus })}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div className="card-title"><ShieldCheck size={16} style={{ color: 'var(--accent)' }} />专注守护</div>
                    <div className="card-sub">全局后台非侵入式干扰提醒：切换页面或最小化后仍生效，命中关键词时弹窗提示</div>
                  </div>
                  <button
                    className={`switch ${settings.focusGuardEnabled ? 'on' : ''}`}
                    onClick={() => void updateSettings({ focusGuardEnabled: !settings.focusGuardEnabled })}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>

                <div className="field" style={{ maxWidth: 180 }}>
                  <label>检测间隔（秒）</label>
                  <input className="input sm" type="number" min="2" max="30" value={settings.focusGuardIntervalSec}
                    onChange={(e) => void updateSettings({ focusGuardIntervalSec: Number(e.target.value) })} />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {settings.focusGuardRules.map((r, i) => (
                    <div key={blockRuleKey(r)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) => {
                          const next = settings.focusGuardRules.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x))
                          void updateSettings({ focusGuardRules: next })
                        }}
                      />
                      <span style={{ flex: 1, fontSize: 13 }}>{r.keyword}</span>
                      <span className="badge">{r.scope === 'app' ? '进程名' : r.scope === 'title' ? '窗口标题' : '两者'}</span>
                      <button
                        className="icon-btn sm danger"
                        onClick={() => void updateSettings({ focusGuardRules: settings.focusGuardRules.filter((_, j) => j !== i) })}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                    <input
                      className="input sm"
                      placeholder="屏蔽关键词，如 微博 / youtube"
                      value={newBlockKw}
                      onChange={(e) => setNewBlockKw(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') void addBlockRule() }}
                    />
                    <select className="select sm" style={{ width: 110 }} value={newBlockScope} onChange={(e) => setNewBlockScope(e.target.value as BlockRule['scope'])}>
                      <option value="title">窗口标题</option>
                      <option value="app">进程名</option>
                      <option value="both">两者</option>
                    </select>
                    <button className="btn sm" onClick={() => void addBlockRule()}><Plus size={14} />添加</button>
                  </div>
                </div>
              </div>
            </>
          )}

          {section === 'tracking' && (
            <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div className="card-title"><Activity size={16} style={{ color: 'var(--accent)' }} />自动活动追踪</div>
                  <div className="card-sub">
                    {!isWin
                      ? '当前系统暂不支持前台窗口采集（仅 Windows）'
                      : breakTimer
                        ? '休息期间已暂停采集，避免将休息时间计入日常记录'
                        : focus && settings.autoEnabled
                          ? focus.segmentStartAt === null
                            ? '专注已暂停，应用采集同步暂停'
                            : focus.activeAppSegment
                              ? `专注中仅采集应用明细（不重复计工时）：${focus.activeAppSegment.app}`
                              : '专注中仅采集应用明细，不重复累计总时长'
                          : autoIdle
                            ? '检测到长时间无操作，已自动暂停采集'
                            : autoCurrent
                              ? `正在追踪：${autoCurrent.app} · ${CATEGORY_LABEL[autoCurrent.category]}`
                              : '后台低开销采样：专注时仅记应用明细不双计，休息与锁屏时自动暂停'}
                  </div>
                </div>
                <button
                  className={`switch ${settings.autoEnabled ? 'on' : ''}`}
                  disabled={!isWin}
                  onClick={async () => {
                    await updateSettings({ autoEnabled: !settings.autoEnabled })
                    showToast(!settings.autoEnabled ? '自动追踪已开启' : '自动追踪已关闭')
                  }}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="field-row-3">
                <div className="field">
                  <label>采样间隔(秒)</label>
                  <input className="input sm" type="number" min="10" max="600" value={settings.autoIntervalSec}
                    onChange={(e) => void updateSettings({ autoIntervalSec: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>最短记录(秒)</label>
                  <input className="input sm" type="number" min="10" max="600" value={settings.autoMinSec}
                    onChange={(e) => void updateSettings({ autoMinSec: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>无操作暂停(秒)</label>
                  <input className="input sm" type="number" min="0" max="3600" value={settings.autoIdlePauseSec}
                    onChange={(e) => void updateSettings({ autoIdlePauseSec: Number(e.target.value) })} />
                  <span className="field-hint">0 为关闭 AFK 检测</span>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>归类规则</div>
                    <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>按顺序匹配，越靠前优先级越高</div>
                  </div>
                  <button
                    className="btn ghost sm"
                    onClick={() => void updateSettings({ autoRules: DEFAULT_AUTO_RULES.map((r) => ({ ...r })) })}
                  >
                    <RotateCcw size={13} />恢复默认
                  </button>
                </div>

                <div style={{ maxHeight: 340, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, marginRight: -12, paddingRight: 4 }}>
                  {settings.autoRules.map((r) => (
                    <div className={`rule-row ${r.enabled ? '' : 'off'}`} key={r.id}>
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) => void updateSettings({
                          autoRules: settings.autoRules.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)),
                        })}
                      />
                      <input
                        className="input sm"
                        value={r.keyword}
                        onChange={(e) => void updateSettings({
                          autoRules: settings.autoRules.map((x) => (x.id === r.id ? { ...x, keyword: e.target.value } : x)),
                        })}
                      />
                      <select
                        className="select sm"
                        value={r.scope ?? 'both'}
                        onChange={(e) => void updateSettings({
                          autoRules: settings.autoRules.map((x) => (x.id === r.id ? { ...x, scope: e.target.value as 'app' | 'title' | 'both' } : x)),
                        })}
                      >
                        <option value="app">进程名</option>
                        <option value="title">窗口标题</option>
                        <option value="both">两者</option>
                      </select>
                      <select
                        className="select sm"
                        value={r.category}
                        onChange={(e) => void updateSettings({
                          autoRules: settings.autoRules.map((x) => (x.id === r.id ? { ...x, category: e.target.value as TimeCategory } : x)),
                        })}
                      >
                        {CATEGORY_LIST.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                      </select>
                      <button
                        className="icon-btn sm danger"
                        onClick={() => void updateSettings({ autoRules: settings.autoRules.filter((x) => x.id !== r.id) })}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="rule-add-row">
                  <input className="input sm" placeholder="新关键词，如 figma" value={newRuleKw}
                    onChange={(e) => setNewRuleKw(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void addAutoRule() }} />
                  <select className="select sm" value={newRuleScope} onChange={(e) => setNewRuleScope(e.target.value as 'app' | 'title' | 'both')}>
                    <option value="both">两者</option>
                    <option value="app">进程名</option>
                    <option value="title">窗口标题</option>
                  </select>
                  <select className="select sm" value={newRuleCat} onChange={(e) => setNewRuleCat(e.target.value as TimeCategory)}>
                    {CATEGORY_LIST.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                  </select>
                  <button className="btn sm" onClick={() => void addAutoRule()}><Plus size={14} />添加</button>
                </div>
              </div>
            </div>
          )}

          {section === 'smart' && (
            <div className="card card-pad">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <div className="card-title"><SlidersHorizontal size={16} style={{ color: 'var(--accent)' }} />智能归类学习</div>
                  <div className="card-sub">纯本地统计你在时间明细中修正自动记录分类的偏好，零联网</div>
                </div>
                <span className="badge">已记录 {classifyCorrections.length} 次修正</span>
              </div>

              {suggestions.length === 0 ? (
                <EmptyState
                  icon={SlidersHorizontal}
                  title="暂无待确认建议"
                  hint="在「分析与报告 → 时间明细」中直接修改自动记录的分类，同一偏好出现 2 次后会自动生成建议"
                />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {suggestions.map((rule) => (
                    <div
                      key={learnedRuleKey(rule.keyword, rule.scope)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: 12,
                        borderRadius: 10,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border-soft)',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                          <span>{rule.keyword}</span>
                          <span className="badge">{rule.scope === 'app' ? '进程名' : rule.scope === 'title' ? '窗口标题' : '两者'}</span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 3 }}>
                          建议归入 <strong>{CATEGORY_LABEL[rule.category]}</strong> · 命中 {rule.hits} 次 · 置信度 {Math.round(rule.confidence * 100)}%
                        </div>
                        <div className="progress-track thin" style={{ marginTop: 6, maxWidth: 200 }}>
                          <div className="progress-fill" style={{ width: `${Math.round(rule.confidence * 100)}%` }} />
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn sm" onClick={async () => { await adoptLearnedRule(rule); showToast('已采纳，优先生效', { variant: 'success' }) }}>采纳</button>
                        <button className="btn ghost sm" onClick={async () => { await dismissLearnedRule(rule); showToast('已忽略') }}>忽略</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {section === 'obsidian' && <ObsidianSettings />}

          {section === 'shortcuts' && (
            <div className="card card-pad">
              <div className="card-title" style={{ marginBottom: 14 }}>快捷键一览</div>
              <div className="shortcut-grid">
              {([
                ['打开命令面板 / 快速搜索', ['Ctrl', 'K']],
                ['切换到专注工作台', ['Ctrl', '1']],
                ['切换到日程安排', ['Ctrl', '2']],
                ['切换到待办任务', ['Ctrl', '3']],
                ['切换到分析与报告', ['Ctrl', '4']],
                ['打开设置', ['Ctrl', ',']],
                ['开始 / 暂停 / 继续专注（专注页）', ['Space']],
                ['打开 / 关闭独立玻璃悬浮窗', ['Ctrl', 'Shift', 'M']],
                ['全局锁定 / 解锁悬浮窗（鼠标穿透）', ['Ctrl', 'Shift', 'L']],
                ['全局开始 / 结束专注', ['Ctrl', 'Shift', 'F']],
                ['全局显示 / 隐藏窗口', ['Ctrl', 'Shift', 'D']],
                ['打开快捷键速查', ['?']],
              ] as [string, string[]][]).map(([label, keys]) => (
                <div className="shortcut-row" key={label}>
                  <span>{label}</span>
                  <span style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    {keys.map((k) => <kbd className="kbd" key={k}>{k}</kbd>)}
                  </span>
                </div>
              ))}
              </div>
            </div>
          )}

          {section === 'data' && (
            <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              {isTauri && (
                <>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div className="card-title">数据存储位置</div>
                      {storageInfo && (
                        <span
                          className="chip"
                          style={{
                            fontSize: 11,
                            padding: '2px 8px',
                            color: storageInfo.isCustom ? 'var(--accent)' : 'var(--text-sub)',
                          }}
                        >
                          {storageInfo.isCustom ? '自定义位置' : '默认位置'}
                        </span>
                      )}
                    </div>
                    <div className="card-sub">
                      包含数据库（timerecoder-db.json）、窗口状态与后台追踪日志；更改位置后会自动无损迁移，无需重启
                    </div>
                    <div
                      className="mono"
                      style={{
                        marginTop: 12,
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'var(--inset)',
                        border: '1px solid var(--border-soft)',
                        fontSize: 12,
                        color: 'var(--text-strong)',
                        wordBreak: 'break-all',
                        userSelect: 'text',
                      }}
                    >
                      {storageInfo ? storageInfo.currentDir : '正在读取存储位置…'}
                    </div>
                    {storageInfo && (
                      <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginTop: 6 }}>
                        当前占用 {fmtBytes(storageInfo.totalSizeBytes)}（数据库 {fmtBytes(storageInfo.dbSizeBytes)}）
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
                      <button
                        className="btn"
                        disabled={migratingStorage}
                        onClick={() => void doMigrateStorage(false)}
                      >
                        <FolderOpen size={14} />{migratingStorage ? '迁移中…' : '更改存储位置'}
                      </button>
                      <button
                        className="btn ghost"
                        onClick={() => {
                          void window.electronAPI?.storageOpenDir?.().catch(() => {
                            showToast('无法打开存储文件夹', { variant: 'warning' })
                          })
                        }}
                      >
                        打开文件夹
                      </button>
                      {storageInfo?.isCustom && (
                        <button
                          className="btn subtle"
                          disabled={migratingStorage}
                          onClick={() => void doMigrateStorage(true)}
                        >
                          <RotateCcw size={14} />恢复默认位置
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="focus-divider" />
                </>
              )}

              <div>
                <div className="card-title">数据备份与导出</div>
                <div className="card-sub">
                  {isTauri
                    ? '所有业务数据实时镜像保存至本机磁盘 JSON，兼容 v1 与 v2 备份导入导出'
                    : '所有业务数据默认保存在本机 IndexedDB，兼容 v1 与 v2 JSON 备份'}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
                  <button className="btn" onClick={() => void doExportJson()}>
                    <Download size={14} />导出 JSON 备份
                  </button>
                  <label className="btn ghost" style={{ cursor: 'pointer' }}>
                    <Upload size={14} />导入 JSON 备份
                    <input
                      type="file"
                      accept="application/json"
                      hidden
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f) void doImportJson(f)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  <button
                    className="btn ghost"
                    onClick={async () => {
                      if (!entries.length) { showToast('暂无时间记录可导出', { variant: 'warning' }); return }
                      await exportReport({
                        kind: 'csv',
                        csv: entriesToCsv(entries, projects, tasks),
                        fileBase: `timerecoder-all-entries-${new Date().toISOString().slice(0, 10)}`,
                      })
                      showToast('全部记录已导出为 CSV', { variant: 'success' })
                    }}
                  >
                    <Download size={14} />导出全部 CSV
                  </button>
                </div>
              </div>

              <div className="focus-divider" />

              <div>
                <div className="card-title">体验与维护</div>
                <div className="card-sub">首次使用可一键载入近 14 天的模拟项目、任务与专注记录体验完整图表</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
                  <button
                    className="btn subtle"
                    onClick={async () => {
                      await seedDemoData()
                      showToast('已载入近 14 天体验数据', { variant: 'success' })
                    }}
                  >
                    <Database size={14} />载入体验数据
                  </button>
                  <button className="btn danger" onClick={() => setConfirmReset(true)}>
                    <Trash2 size={14} />清空全部数据
                  </button>
                </div>
              </div>
            </div>
          )}

          {section === 'about' && (
            <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <img
                    src={appIcon}
                    alt="TimeRecoder"
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 11,
                      display: 'block',
                      boxShadow: '0 0 0 0.5px var(--border-strong), 0 4px 14px -2px rgba(0, 0, 0, 0.24)',
                      flexShrink: 0,
                    }}
                  />
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-strong)' }}>TimeRecoder</div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>版本 v{version} · 本地优先桌面时间工作站</div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => openExternalUrl(GITHUB_REPO_URL)}
                  >
                    <ExternalLink size={14} />GitHub 仓库
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => useUIStore.getState().openWhatsNew(version, null)}
                  >
                    查看更新日志
                  </button>
                </div>
              </div>
              <div style={{ fontSize: 13.5, color: 'var(--text-sub)', lineHeight: 1.8 }}>
                <div>专注、排程、任务、复盘一体闭环。</div>
                <div>技术栈：{isTauri ? 'Tauri 2 (Rust + WebView2) · React 18 · TypeScript · Zustand · Dexie · Recharts' : 'Electron · React 18 · TypeScript · Zustand · Dexie · Recharts · Web Audio API'}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>GitHub 仓库：</span>
                  <a
                    href={GITHUB_REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.preventDefault()
                      openExternalUrl(GITHUB_REPO_URL)
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      color: 'var(--accent)',
                      textDecoration: 'none',
                      fontWeight: 500,
                    }}
                  >
                    {GITHUB_REPO_URL}
                    <ExternalLink size={12} />
                  </a>
                </div>
                <div style={{ color: 'var(--text-faint)', marginTop: 6 }}>
                  隐私声明：所有数据仅存储在本机，零云端上传、零外部追踪脚本、零第三方 API 依赖。
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {confirmReset && (
        <Modal
          title="确认清空全部数据？"
          onClose={() => setConfirmReset(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setConfirmReset(false)}>取消</button>
              <button
                className="btn danger"
                onClick={async () => {
                  await resetAllData()
                  setConfirmReset(false)
                  showToast('已清空所有本地数据', { variant: 'info' })
                }}
              >
                确认清空
              </button>
            </>
          }
        >
          <p style={{ fontSize: 13.5, color: 'var(--text-sub)', lineHeight: 1.65 }}>
            此操作将永久删除本机所有项目、任务、日程、时间记录与自定义设置。建议先导出一份 JSON 备份。
          </p>
        </Modal>
      )}
    </div>
  )
}
