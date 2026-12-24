import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  ChevronDown, Maximize2, Music2, Pause, Play, Plus, SkipBack, SkipForward, Square, X,
} from 'lucide-react'
import { fmtDurationShort, fmtTime } from '../domain/time'
import { formatScheduleQuickDuration } from '../domain/scheduleTrigger'
import { applyGlassOpacityToDom } from '../domain/glass'
import { useMediaControl } from '../hooks/useMediaControl'
import type { FloatingCommand, FloatingStatePayload, FloatingWidgetStyle, MediaStatePayload } from '../types'

const STYLE_OPTIONS: { id: FloatingWidgetStyle; label: string }[] = [
  { id: 'timer', label: '计时' },
  { id: 'work-hours', label: '工时' },
  { id: 'expanded', label: '双显' },
  { id: 'minimal', label: '极简' },
]

type EmblemTone = 'active' | 'break' | 'amber' | 'paused' | 'idle'

function RizeEmblem({
  size = 'md',
  pct,
  tone,
}: {
  size?: 'md' | 'sm'
  pct: number
  tone: EmblemTone
}) {
  const r = 7.2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, pct))
  const isIdle = tone === 'idle'
  const isPaused = tone === 'paused'
  const arcPct = isIdle && clamped <= 0.2 ? 25 : clamped
  const strokeColor =
    tone === 'break'
      ? 'var(--green)'
      : tone === 'amber'
        ? 'var(--amber)'
        : tone === 'active'
          ? 'var(--accent)'
          : 'var(--text-faint)'
  const handAngleDeg = (isIdle && clamped <= 0.2 ? 12.5 : arcPct) * 3.6 - 90
  const handRad = (handAngleDeg * Math.PI) / 180
  const hx = 10 + Math.cos(handRad) * 4.2
  const hy = 10 + Math.sin(handRad) * 4.2
  const svgSize = size === 'sm' ? 18 : 20

  return (
    <span className={`rize-emblem ${size === 'sm' ? 'sm' : ''} ${tone}`} aria-hidden="true">
      <svg width={svgSize} height={svgSize} viewBox="0 0 20 20" fill="none">
        <circle cx="10" cy="10" r={r} stroke="currentColor" strokeOpacity={0.20} strokeWidth={1.4} />
        <circle
          cx="10"
          cy="10"
          r={r}
          stroke={strokeColor}
          strokeWidth={1.55}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - arcPct / 100)}
          transform="rotate(-90 10 10)"
        />
        {isPaused ? (
          <>
            <rect x="7.8" y="7" width="1.5" height="6" rx="0.75" fill="currentColor" fillOpacity={0.82} />
            <rect x="10.7" y="7" width="1.5" height="6" rx="0.75" fill="currentColor" fillOpacity={0.82} />
          </>
        ) : (
          <>
            <line
              x1="10"
              y1="10"
              x2={hx.toFixed(2)}
              y2={hy.toFixed(2)}
              stroke={isIdle ? 'currentColor' : strokeColor}
              strokeOpacity={isIdle ? 0.72 : 1}
              strokeWidth={1.4}
              strokeLinecap="round"
            />
            <circle cx="10" cy="10" r="1.2" fill="currentColor" fillOpacity={0.9} />
          </>
        )}
      </svg>
    </span>
  )
}

export const DEFAULT_FLOATING_STATE: FloatingStatePayload = {
  active: false,
  paused: false,
  mode: 'idle',
  label: '准备专注',
  timeText: '25:00',
  progress: 0,
  theme: 'dark',
  accent: 'indigo',
  glassOpacity: 60,
  defaultMin: 25,
  todayFocusSec: 0,
  dailyFocusGoalMin: 120,
  todayGoalPct: 0,
  todaySessions: 0,
  overdueBreak: false,
  upcomingEvent: null,
  presets: [25, 50, 90],
  widgetStyle: 'timer',
  autoHideOnHover: false,
}

interface ShellProps {
  state: FloatingStatePayload
  media?: MediaStatePayload
  standalone: boolean
  onCmd: (cmd: FloatingCommand) => void
  onAlignChange?: (align: 'left' | 'right') => void
  inAppPos?: { x: number; y: number }
  onInAppMove?: (x: number, y: number) => void
}

export function RizeFloatingShell({ state, media, standalone, onCmd, onAlignChange, inAppPos, onInAppMove }: ShellProps) {
  const pillRef = useRef<HTMLDivElement>(null)
  const stackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    startScreenX: number
    startScreenY: number
    startClientX: number
    startClientY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)

  const [pillSize, setPillSize] = useState({ w: 168, h: 44 })
  const pillSizeRef = useRef(pillSize)
  pillSizeRef.current = pillSize
  const [menuOpen, setMenuOpen] = useState(() => {
    if (standalone && typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('menu') === '1'
    }
    return false
  })
  const menuOpenRef = useRef(menuOpen)
  menuOpenRef.current = menuOpen
  const [hovered, setHovered] = useState(false)
  const hoverLeaveTimerRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const draggingRef = useRef(false)
  const lastWindowSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const onAlignChangeRef = useRef(onAlignChange)
  onAlignChangeRef.current = onAlignChange
  const onInAppMoveRef = useRef(onInAppMove)
  onInAppMoveRef.current = onInAppMove
  const [dismissedEventId, setDismissedEventId] = useState<number | null>(null)

  const clearHoverLeaveTimer = () => {
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current)
      hoverLeaveTimerRef.current = null
    }
  }

  useEffect(() => {
    if (!standalone) {
      if (!state.autoHideOnHover) {
        clearHoverLeaveTimer()
        setHovered(false)
      }
      return () => clearHoverLeaveTimer()
    }
    if (!state.autoHideOnHover) {
      setHovered(false)
      return
    }
    return window.electronAPI?.onFloatingHover?.((nextHovered) => {
      setHovered(nextHovered)
    })
  }, [standalone, state.autoHideOnHover])

  const expandedStyle: FloatingWidgetStyle =
    state.widgetStyle === 'minimal' ? 'timer' : state.widgetStyle
  const effectiveStyle: FloatingWidgetStyle = state.autoHideOnHover
    ? (hovered || menuOpen || dragging ? expandedStyle : 'minimal')
    : state.widgetStyle
  const isMinimal = effectiveStyle === 'minimal'
  const useNativeDrag = standalone && !isMinimal && !window.electronAPI?.isTauri
  const isBreak = state.mode === 'break'
  const isFocusLive = state.active && !isBreak && !state.paused
  const isPaused = state.active && state.paused
  const upcoming = state.upcomingEvent && state.upcomingEvent.id !== dismissedEventId
    ? state.upcomingEvent
    : null

  useLayoutEffect(() => {
    const el = pillRef.current
    if (!el) return
    const sync = () => {
      const r = el.getBoundingClientRect()
      const w = Math.max(44, Math.round(r.width))
      const h = Math.max(44, Math.round(r.height))
      setPillSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [effectiveStyle])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (stackRef.current && !stackRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  useLayoutEffect(() => {
    if (!standalone) return
    const stackEl = stackRef.current
    if (!stackEl) return
    const FIXED_OPEN_W = 276
    const syncWindowSize = () => {
      const r = stackEl.getBoundingClientRect()
      const measuredW = Math.ceil(r.width) + 28
      const targetW = isMinimal && !menuOpen && !upcoming
        ? Math.max(72, measuredW)
        : Math.max(FIXED_OPEN_W, measuredW)
      const targetH = Math.max(74, Math.ceil(r.height) + 30)
      if (lastWindowSizeRef.current.w === targetW && lastWindowSizeRef.current.h === targetH) return
      lastWindowSizeRef.current = { w: targetW, h: targetH }
      window.electronAPI?.resizeFloatingWindow?.(targetW, targetH)?.then((nextAlign) => {
        if (nextAlign === 'left' || nextAlign === 'right') onAlignChangeRef.current?.(nextAlign)
      }).catch(() => { /* ignore */ })
    }
    syncWindowSize()
    const ro = new ResizeObserver(syncWindowSize)
    ro.observe(stackEl)
    return () => ro.disconnect()
  }, [standalone, menuOpen, effectiveStyle, Boolean(upcoming), Boolean(media?.hasSession)])

  useEffect(() => {
    if (!standalone) return
    return window.electronAPI?.onFloatingToggleMenu?.(() => {
      setMenuOpen((v) => !v)
    })
  }, [standalone])

  useEffect(() => {
    if (!standalone || !menuOpen) return
    const onWinBlur = () => setMenuOpen(false)
    window.addEventListener('blur', onWinBlur)
    return () => window.removeEventListener('blur', onWinBlur)
  }, [standalone, menuOpen])

  const endDrag = (pointerId?: number, allowClick = true) => {
    const d = dragRef.current
    if (!d) return
    if (pointerId !== undefined && d.pointerId !== pointerId) return
    dragRef.current = null
    draggingRef.current = false
    setDragging(false)
    const el = pillRef.current
    if (el && el.hasPointerCapture?.(d.pointerId)) {
      try { el.releasePointerCapture(d.pointerId) } catch { /* ignore */ }
    }
    if (standalone && !window.electronAPI?.isTauri) {
      window.electronAPI?.endFloatingDrag?.()
    }
    if (allowClick && !d.moved) {
      setMenuOpen((v) => !v)
    }
  }

  useEffect(() => {
    const onWinMove = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d || d.pointerId !== e.pointerId) return
      if ((e.buttons & 1) === 0) {
        endDrag(e.pointerId, false)
        return
      }
      const dx = e.screenX - d.startScreenX
      const dy = e.screenY - d.startScreenY
      const cdx = e.clientX - d.startClientX
      const cdy = e.clientY - d.startClientY
      if (!d.moved && (Math.hypot(dx, dy) > 4 || Math.hypot(cdx, cdy) > 4)) {
        if (standalone && window.electronAPI?.isTauri && window.electronAPI?.startNativeDrag) {
          const el = pillRef.current
          if (el && el.hasPointerCapture?.(d.pointerId)) {
            try { el.releasePointerCapture(d.pointerId) } catch { /* ignore */ }
          }
          dragRef.current = null
          draggingRef.current = false
          setDragging(false)
          window.electronAPI.startNativeDrag()
          return
        }
        d.moved = true
        draggingRef.current = true
        setDragging(true)
      }
      if (d.moved) {
        if (standalone) {
          window.electronAPI?.moveFloatingDrag?.(dx, dy)
        } else if (onInAppMoveRef.current) {
          const minX = Math.max(56, pillSizeRef.current.w + 12)
          const maxX = Math.max(minX, window.innerWidth - 12)
          const maxY = Math.max(12, window.innerHeight - 56)
          const nx = Math.max(minX, Math.min(maxX, d.originX + cdx))
          const ny = Math.max(12, Math.min(maxY, d.originY + cdy))
          onInAppMoveRef.current(nx, ny)
        }
      }
    }
    const onWinUp = (e: PointerEvent) => endDrag(e.pointerId, true)
    const onWinCancel = (e: PointerEvent) => endDrag(e.pointerId, false)
    const onWinBlur = () => endDrag(undefined, false)

    window.addEventListener('pointermove', onWinMove)
    window.addEventListener('pointerup', onWinUp)
    window.addEventListener('pointercancel', onWinCancel)
    window.addEventListener('blur', onWinBlur)
    return () => {
      window.removeEventListener('pointermove', onWinMove)
      window.removeEventListener('pointerup', onWinUp)
      window.removeEventListener('pointercancel', onWinCancel)
      window.removeEventListener('blur', onWinBlur)
    }
  }, [standalone])

  const onPillPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    dragRef.current = {
      pointerId: e.pointerId,
      startScreenX: e.screenX,
      startScreenY: e.screenY,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: inAppPos?.x ?? 0,
      originY: inAppPos?.y ?? 0,
      moved: false,
    }
    if (standalone && !window.electronAPI?.isTauri) {
      window.electronAPI?.startFloatingDrag?.()
    }
  }

  const borderPct = effectiveStyle === 'work-hours' || (!state.active && effectiveStyle === 'expanded')
    ? state.todayGoalPct
    : state.active
      ? Math.max(0, Math.min(100, state.progress))
      : state.todayGoalPct
  const strokeTone = isBreak
    ? 'var(--green)'
    : state.overdueBreak
      ? 'var(--amber)'
      : isPaused
        ? 'var(--text-faint)'
        : 'var(--accent)'

  const orbTone = isBreak
    ? 'break'
    : state.overdueBreak
      ? 'amber'
      : isPaused
        ? 'paused'
        : isFocusLive
          ? 'active'
          : 'idle'

  const shortStatus = isBreak
    ? '休息'
    : state.active
      ? state.paused
        ? '已暂停'
        : state.label
      : state.overdueBreak
        ? '该休息了'
        : '待机'

  const todayText = state.todayFocusSec > 0 ? fmtDurationShort(state.todayFocusSec) : '0m'
  const goalText = `${Math.round(state.dailyFocusGoalMin / 60 * 10) / 10}h`
  const rx = Math.max(0, (pillSize.h - 2) / 2)

  return (
    <div
      ref={stackRef}
      className={`rize-stack ${standalone ? 'standalone' : ''}`}
      onPointerEnter={!standalone && state.autoHideOnHover ? () => {
        clearHoverLeaveTimer()
        setHovered(true)
      } : undefined}
      onPointerLeave={!standalone && state.autoHideOnHover ? () => {
        clearHoverLeaveTimer()
        hoverLeaveTimerRef.current = window.setTimeout(() => {
          hoverLeaveTimerRef.current = null
          if (!draggingRef.current && !menuOpenRef.current) setHovered(false)
        }, 280)
      } : undefined}
    >
      <div
        ref={pillRef}
        className={`rize-pill ${effectiveStyle} ${useNativeDrag ? 'native-drag' : ''} ${!isMinimal ? 'has-menu-btn' : ''} ${dragging ? 'dragging' : ''} ${state.overdueBreak ? 'overdue' : ''}`}
        role="button"
        tabIndex={0}
        aria-expanded={menuOpen}
        aria-label="TimeRecoder 悬浮计时窗"
        data-tauri-drag-region={useNativeDrag ? '' : undefined}
        onContextMenu={standalone ? (e) => {
          e.preventDefault()
          setMenuOpen((v) => !v)
        } : undefined}
        onPointerDown={useNativeDrag
          ? (e) => {
              if (e.button === 0 && window.electronAPI?.startNativeDrag) {
                window.electronAPI.startNativeDrag()
              }
            }
          : onPillPointerDown}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setMenuOpen((v) => !v)
          }
        }}
      >
        <svg
          className="rize-border-svg"
          width={pillSize.w}
          height={pillSize.h}
          viewBox={`0 0 ${pillSize.w} ${pillSize.h}`}
          aria-hidden="true"
        >
          <rect
            className="rize-border-track"
            x="1"
            y="1"
            width={Math.max(1, pillSize.w - 2)}
            height={Math.max(1, pillSize.h - 2)}
            rx={rx}
            ry={rx}
          />
          <rect
            className="rize-border-progress"
            x="1"
            y="1"
            width={Math.max(1, pillSize.w - 2)}
            height={Math.max(1, pillSize.h - 2)}
            rx={rx}
            ry={rx}
            pathLength={100}
            style={{
              stroke: strokeTone,
              strokeDasharray: '100',
              strokeDashoffset: `${100 - Math.max(0, Math.min(100, borderPct))}`,
              opacity: borderPct > 0.2 ? 1 : 0,
            }}
          />
        </svg>

        <RizeEmblem pct={borderPct} tone={orbTone} />

        {effectiveStyle === 'timer' && (
          <div className="rize-content">
            <span className="rize-clock tabular">{state.timeText}</span>
            <span className="rize-divider" aria-hidden="true" />
            <span className="rize-sub truncate">{shortStatus}</span>
          </div>
        )}

        {effectiveStyle === 'work-hours' && (
          <div className="rize-content">
            <span className="rize-clock tabular">{todayText}</span>
            <span className="rize-pct tabular">{state.todayGoalPct}%</span>
          </div>
        )}

        {effectiveStyle === 'expanded' && (
          <div className="rize-content">
            <span className="rize-clock tabular">{state.timeText}</span>
            <span className="rize-divider" aria-hidden="true" />
            <span className="rize-work-inline tabular">{todayText}</span>
            <span className="rize-pct tabular">{state.todayGoalPct}%</span>
          </div>
        )}

        {!isMinimal && (
          <button
            type="button"
            className={`rize-menu-btn ${menuOpen ? 'open' : ''}`}
            aria-label={menuOpen ? '收起快捷菜单' : '展开快捷菜单'}
            aria-expanded={menuOpen}
            title="快捷控制菜单"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen((v) => !v)
            }}
          >
            <ChevronDown size={13} strokeWidth={2} />
          </button>
        )}
      </div>

      {upcoming && !menuOpen && (() => {
        const upcomingMins = upcoming.plannedMin > 0 ? upcoming.plannedMin : state.defaultMin
        const upcomingDurLabel = formatScheduleQuickDuration(upcomingMins)
        const upcomingRange = upcoming.endAt ? `${fmtTime(upcoming.startAt)}–${fmtTime(upcoming.endAt)}` : ''
        const isFocusRunning = state.active && state.mode === 'focus'
        const rangeSuffix = upcomingRange ? `（${upcomingRange}）` : ''
        return (
          <div className="rize-upcoming">
            <span className="rize-upcoming-dot" style={{ background: upcoming.color }} />
            <div className="rize-upcoming-text">
              <div className="rize-upcoming-title truncate">{upcoming.title}</div>
              <div className="rize-upcoming-meta tabular">
                {upcoming.isLive ? '正在进行' : `${upcoming.minsUntil} 分钟后开始`}
              </div>
            </div>
            {upcoming.type === 'break' ? (
              <button
                className="rize-upcoming-cta tabular"
                title={isFocusRunning
                  ? `结束当前专注并按日程休息 ${upcomingMins} 分钟${rangeSuffix}`
                  : `按日程休息 ${upcomingMins} 分钟${rangeSuffix}`}
                onClick={() => {
                  onCmd({
                    type: 'start-break',
                    kind: 'short',
                    plannedMin: upcomingMins,
                    replaceActive: isFocusRunning,
                  })
                  setDismissedEventId(upcoming.id)
                }}
              >
                休息 {upcomingDurLabel}
              </button>
            ) : upcoming.type !== 'meeting' ? (
              <button
                className="rize-upcoming-cta tabular"
                title={isFocusRunning
                  ? `结束当前专注并按日程专注 ${upcomingMins} 分钟${rangeSuffix}`
                  : `按日程专注 ${upcomingMins} 分钟${rangeSuffix}`}
                onClick={() => {
                  onCmd({
                    type: 'start',
                    taskId: upcoming.taskId,
                    projectId: upcoming.projectId,
                    plannedMin: upcomingMins,
                    label: upcoming.taskId === undefined ? upcoming.title : undefined,
                    replaceActive: isFocusRunning,
                  })
                  setDismissedEventId(upcoming.id)
                }}
              >
                {isFocusRunning ? '切换' : '专注'} {upcomingDurLabel}
              </button>
            ) : null}
            <button
              className="rize-upcoming-dismiss"
              aria-label="忽略日程提醒"
              onClick={() => setDismissedEventId(upcoming.id)}
            >
              <X size={11} />
            </button>
          </div>
        )
      })()}

      {menuOpen && (
        <div
          className="rize-menu"
          role="dialog"
          aria-label="悬浮窗快捷控制"
        >
          <div className="rize-menu-head">
            <div className="rize-menu-status">
              <RizeEmblem size="sm" pct={borderPct} tone={orbTone} />
              <div className="rize-menu-meta">
                <div className="rize-menu-title truncate">{state.active ? state.label : '准备开始专注'}</div>
                <div className="rize-menu-sub tabular">
                  今日 {todayText} / {goalText} · {state.todayGoalPct}% · {state.todaySessions} 轮
                </div>
              </div>
            </div>
            <div className="rize-menu-bar">
              <i style={{ width: `${Math.max(0, Math.min(100, state.todayGoalPct))}%`, background: state.todayGoalPct >= 100 ? 'var(--green)' : 'var(--accent)' }} />
            </div>
          </div>

          <div className="rize-menu-controls">
            {isBreak ? (
              <button className="rize-act-btn primary full" onClick={() => onCmd({ type: 'skip-break' })}>
                跳过休息，返回专注
              </button>
            ) : !state.active ? (
              <div className="rize-preset-row">
                {(state.presets.length ? state.presets : [25, 50, 90]).slice(0, 3).map((m, idx) => (
                  <button
                    key={m}
                    className={`rize-act-btn tabular ${idx === 0 ? 'primary' : ''}`}
                    onClick={() => onCmd({ type: 'start', plannedMin: m })}
                  >
                    {idx === 0 && <Play size={11} fill="currentColor" />}
                    {m}m
                  </button>
                ))}
              </div>
            ) : (
              <div className="rize-live-row">
                {state.paused ? (
                  <button className="rize-act-btn primary" onClick={() => onCmd({ type: 'resume' })}>
                    <Play size={11} fill="currentColor" />继续
                  </button>
                ) : (
                  <button className="rize-act-btn primary" onClick={() => onCmd({ type: 'pause' })}>
                    <Pause size={11} fill="currentColor" />暂停
                  </button>
                )}
                <button className="rize-act-btn" onClick={() => onCmd({ type: 'extend', minutes: 5 })}>
                  <Plus size={11} />5m
                </button>
                <button className="rize-act-btn danger" onClick={() => onCmd({ type: 'finish' })}>
                  <Square size={10} fill="currentColor" />结束
                </button>
              </div>
            )}
          </div>

          <div className="rize-menu-section">
            <span className="rize-menu-label">悬浮样式</span>
            <div className="rize-style-seg" role="group" aria-label="悬浮窗显示模式">
              {STYLE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  className={state.widgetStyle === opt.id ? 'active' : ''}
                  onClick={() => onCmd({ type: 'set-style', style: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rize-menu-toggles">
            <button
              className="rize-toggle-row"
              onClick={() => onCmd({ type: 'set-auto-hide', enabled: !state.autoHideOnHover })}
            >
              <span>自动收起（悬停展开）</span>
              <span className={`switch sm ${state.autoHideOnHover ? 'on' : ''}`}>
                <span className="switch-knob" />
              </span>
            </button>
            {media?.hasSession ? (
              <div className="rize-media-card" aria-label="系统媒体控制">
                <div className="rize-media-cover">
                  {media.thumbnail ? (
                    <img src={media.thumbnail} alt="" draggable={false} />
                  ) : (
                    <Music2 size={13} strokeWidth={1.7} aria-hidden="true" />
                  )}
                </div>
                <div className="rize-media-meta">
                  <div className="rize-media-title truncate">{media.title || '未知曲目'}</div>
                  <div className="rize-media-sub truncate">
                    {media.artist || media.sourceAppName || '系统媒体'}
                  </div>
                </div>
                <div className="rize-media-btns">
                  <button
                    type="button"
                    className="rize-media-btn"
                    disabled={!media.canPrevious}
                    aria-label="上一首"
                    onClick={() => onCmd({ type: 'media-prev' })}
                  >
                    <SkipBack size={11} strokeWidth={1.9} />
                  </button>
                  <button
                    type="button"
                    className={`rize-media-btn play ${media.playing ? 'playing' : ''}`}
                    disabled={!media.canPlayPause}
                    aria-label={media.playing ? '暂停播放' : '继续播放'}
                    onClick={() => onCmd({ type: 'media-toggle' })}
                  >
                    {media.playing ? (
                      <Pause size={10} fill="currentColor" />
                    ) : (
                      <Play size={10} fill="currentColor" style={{ marginLeft: 1 }} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="rize-media-btn"
                    disabled={!media.canNext}
                    aria-label="下一首"
                    onClick={() => onCmd({ type: 'media-next' })}
                  >
                    <SkipForward size={11} strokeWidth={1.9} />
                  </button>
                </div>
              </div>
            ) : (
              <div className="rize-media-empty">
                <Music2 size={12} strokeWidth={1.6} aria-hidden="true" />
                <span>暂无系统媒体播放</span>
              </div>
            )}
          </div>

          <div className="rize-menu-foot">
            <button className="rize-foot-btn" onClick={() => { setMenuOpen(false); onCmd({ type: 'show-main' }) }}>
              <Maximize2 size={12} />打开主窗口
            </button>
            <button className="rize-foot-btn danger" onClick={() => onCmd({ type: 'close-floating' })}>
              <X size={12} />关闭
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function StandaloneFloatingWidget() {
  const [align, setAlign] = useState<'left' | 'right'>('right')
  const { media } = useMediaControl()
  const [state, setState] = useState<FloatingStatePayload>(() => {
    if (typeof window === 'undefined') return DEFAULT_FLOATING_STATE
    const params = new URLSearchParams(window.location.search)
    if (params.get('demo') === '1') {
      const theme = params.get('theme') === 'light' ? 'light' : 'dark'
      const styleParam = params.get('style')
      const widgetStyle: FloatingWidgetStyle =
        styleParam === 'work-hours' || styleParam === 'expanded' || styleParam === 'minimal'
          ? styleParam
          : 'timer'
      return {
        ...DEFAULT_FLOATING_STATE,
        active: true,
        paused: false,
        mode: 'focus',
        label: '完成专注工作台交互重构',
        timeText: '24:18',
        progress: 42,
        theme,
        accent: 'indigo',
        todayFocusSec: 4500,
        dailyFocusGoalMin: 120,
        todayGoalPct: 63,
        todaySessions: 2,
        widgetStyle,
        upcomingEvent: params.get('upcoming') === '1'
          ? { id: 1, title: '客户 A 周中同步会', type: 'meeting', plannedMin: 60, startAt: Date.now() + 300_000, minsUntil: 5, isLive: false, color: '#4A8796' }
          : null,
      }
    }
    return DEFAULT_FLOATING_STATE
  })

  const lastSyncAtRef = useRef<number>(Date.now())
  const inflightResyncRef = useRef<boolean>(false)

  const applyState = useRef<(next: FloatingStatePayload) => void>(() => {})
  applyState.current = (next: FloatingStatePayload) => {
    lastSyncAtRef.current = Date.now()
    setState(next)
    document.documentElement.dataset.theme = next.theme
    document.documentElement.dataset.accent = next.accent
    applyGlassOpacityToDom(next.glassOpacity ?? 60)
  }

  const resyncNow = useRef<() => void>(() => {})
  resyncNow.current = () => {
    const api = window.electronAPI
    if (!api?.getFloatingState || inflightResyncRef.current) return
    inflightResyncRef.current = true
    void api.getFloatingState()
      .then((s) => {
        if (s) applyState.current(s)
      })
      .catch(() => {
        // ignore transient IPC error
      })
      .finally(() => {
        inflightResyncRef.current = false
      })
  }

  useEffect(() => {
    const isDemo = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1'
    if (isDemo) {
      applyState.current(state)
    }
    const offState = window.electronAPI?.onFloatingState?.((next) => applyState.current(next))
    const offAlign = window.electronAPI?.onFloatingAlign?.((nextAlign) => {
      setAlign(nextAlign)
    })
    resyncNow.current()
    const settleTimer = window.setTimeout(() => resyncNow.current(), 250)
    const onVisible = () => {
      if (document.visibilityState === 'visible') resyncNow.current()
    }
    const onWake = () => resyncNow.current()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onWake)
    window.addEventListener('pageshow', onWake)
    return () => {
      window.clearTimeout(settleTimer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onWake)
      window.removeEventListener('pageshow', onWake)
      offState?.()
      offAlign?.()
    }
  }, [])

  const isRunningTimer = state.active && !state.paused
  useEffect(() => {
    if (!isRunningTimer) return
    const watchdog = window.setInterval(() => {
      if (Date.now() - lastSyncAtRef.current >= 2200) {
        resyncNow.current()
      }
    }, 1000)
    return () => window.clearInterval(watchdog)
  }, [isRunningTimer])

  return (
    <div className={`rize-host standalone ${align === 'left' ? 'align-left' : ''}`}>
      <RizeFloatingShell
        state={state}
        media={media}
        standalone
        onAlignChange={setAlign}
        onCmd={(cmd) => {
          if (cmd.type === 'set-style') {
            setState((prev) => ({ ...prev, widgetStyle: cmd.style }))
          } else if (cmd.type === 'set-auto-hide') {
            setState((prev) => ({ ...prev, autoHideOnHover: cmd.enabled }))
          }
          window.electronAPI?.sendFloatingCommand?.(cmd)
        }}
      />
    </div>
  )
}
