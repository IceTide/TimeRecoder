import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import {
  ArrowUpRight, CalendarDays, Check, CheckCircle2, ChevronDown, Clock, Coffee, ListTodo, Lock, Maximize2, Music2, Pause, Play, Plus, Repeat, SkipBack, SkipForward, Square, X,
} from 'lucide-react'
import { fmtDurationShort, fmtTime } from '../domain/time'
import { formatScheduleQuickDuration } from '../domain/scheduleTrigger'
import { formatFloatingDueBadge } from '../domain/floatingTodos'
import {
  applyFloatingOpacityToDom,
  applyGlassOpacityToDom,
  clampFloatingOpacity,
  clampFloatingScale,
  computeFloatingAlphaTokens,
  DEFAULT_FLOATING_OPACITY,
  DEFAULT_FLOATING_SCALE,
  MAX_FLOATING_OPACITY,
  MAX_FLOATING_SCALE,
  MIN_FLOATING_OPACITY,
  MIN_FLOATING_SCALE,
} from '../domain/glass'
import { useMediaControl } from '../hooks/useMediaControl'
import type { FloatingCommand, FloatingHitRect, FloatingStatePayload, FloatingWidgetStyle, MediaStatePayload } from '../types'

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
  icon = 'clock',
}: {
  size?: 'md' | 'sm'
  pct: number
  tone: EmblemTone
  icon?: 'clock' | 'coffee' | 'check'
}) {
  const r = 7.2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, pct))
  const isIdle = tone === 'idle'
  const isPaused = tone === 'paused'
  const arcPct = icon === 'check' ? 100 : (isIdle && clamped <= 0.2 ? 25 : clamped)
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
    <span className={`rize-emblem ${size === 'sm' ? 'sm' : ''} ${tone} ${icon !== 'clock' ? `icon-${icon}` : ''}`} aria-hidden="true">
      <svg width={svgSize} height={svgSize} viewBox="0 0 20 20" fill="none">
        <circle cx="10" cy="10" r={r} stroke="currentColor" strokeOpacity={icon === 'coffee' ? 0.24 : 0.20} strokeWidth={1.4} />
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
        {icon === 'clock' && (isPaused ? (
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
        ))}
      </svg>
      {icon === 'coffee' && (
        <Coffee size={size === 'sm' ? 9 : 10} strokeWidth={2.1} className="rize-emblem-center-icon" />
      )}
      {icon === 'check' && (
        <Check size={size === 'sm' ? 9 : 10} strokeWidth={2.5} className="rize-emblem-center-icon" />
      )}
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
  floatingOpacity: DEFAULT_FLOATING_OPACITY,
  floatingScale: DEFAULT_FLOATING_SCALE,
  defaultMin: 25,
  todayFocusSec: 0,
  dailyFocusGoalMin: 120,
  todayGoalPct: 0,
  todaySessions: 0,
  overdueBreak: false,
  upcomingEvent: null,
  completedPrompt: null,
  endingSoonPrompt: null,
  breakCompletedPrompt: null,
  continuousMode: false,
  presets: [25, 50, 90],
  widgetStyle: 'timer',
  autoHideOnHover: false,
  locked: false,
  showTodos: false,
  todos: [],
  totalTodoCount: 0,
  focusTaskId: null,
  focusTaskIds: [],
  showSchedule: false,
  scheduleEvents: [],
  totalScheduleCount: 0,
}

interface ShellProps {
  state: FloatingStatePayload
  media?: MediaStatePayload
  standalone: boolean
  align?: 'left' | 'right'
  onCmd: (cmd: FloatingCommand) => void
  onAlignChange?: (align: 'left' | 'right') => void
  inAppPos?: { x: number; y: number }
  onInAppMove?: (x: number, y: number) => void
}

export function RizeFloatingShell({ state, media, standalone, align = 'right', onCmd, onAlignChange, inAppPos, onInAppMove }: ShellProps) {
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
  const lastHitRectsSigRef = useRef('')
  const onAlignChangeRef = useRef(onAlignChange)
  onAlignChangeRef.current = onAlignChange
  const onInAppMoveRef = useRef(onInAppMove)
  onInAppMoveRef.current = onInAppMove
  const [dismissedEventId, setDismissedEventId] = useState<number | null>(null)
  const propOpacity = clampFloatingOpacity(state.floatingOpacity, DEFAULT_FLOATING_OPACITY)
  const propScale = clampFloatingScale(state.floatingScale, DEFAULT_FLOATING_SCALE)
  const [opacityDraft, setOpacityDraft] = useState<number>(propOpacity)
  const [scaleDraft, setScaleDraft] = useState<number>(propScale)
  const opacityTimerRef = useRef<number | null>(null)
  const scaleTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setOpacityDraft(propOpacity)
  }, [propOpacity])

  useEffect(() => {
    setScaleDraft(propScale)
  }, [propScale])

  useEffect(() => () => {
    if (opacityTimerRef.current !== null) window.clearTimeout(opacityTimerRef.current)
    if (scaleTimerRef.current !== null) window.clearTimeout(scaleTimerRef.current)
  }, [])

  const previewFloatingOpacity = (raw: number) => {
    const val = clampFloatingOpacity(raw)
    setOpacityDraft(val)
    if (opacityTimerRef.current !== null) window.clearTimeout(opacityTimerRef.current)
    opacityTimerRef.current = window.setTimeout(() => {
      opacityTimerRef.current = null
      onCmd({ type: 'set-floating-opacity', opacity: val })
    }, 80)
  }

  const commitFloatingOpacity = (raw: number) => {
    const val = clampFloatingOpacity(raw)
    if (opacityTimerRef.current !== null) {
      window.clearTimeout(opacityTimerRef.current)
      opacityTimerRef.current = null
    }
    setOpacityDraft(val)
    onCmd({ type: 'set-floating-opacity', opacity: val })
  }

  const previewFloatingScale = (raw: number) => {
    const val = clampFloatingScale(raw)
    setScaleDraft(val)
    if (scaleTimerRef.current !== null) window.clearTimeout(scaleTimerRef.current)
    scaleTimerRef.current = window.setTimeout(() => {
      scaleTimerRef.current = null
      onCmd({ type: 'set-floating-scale', scale: val })
    }, 80)
  }

  const commitFloatingScale = (raw: number) => {
    const val = clampFloatingScale(raw)
    if (scaleTimerRef.current !== null) {
      window.clearTimeout(scaleTimerRef.current)
      scaleTimerRef.current = null
    }
    setScaleDraft(val)
    onCmd({ type: 'set-floating-scale', scale: val })
  }

  const scaleFactor = scaleDraft / 100
  const floatAlpha = computeFloatingAlphaTokens(opacityDraft)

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

  const isLocked = Boolean(state.locked)

  useEffect(() => {
    if (isLocked) setMenuOpen(false)
  }, [isLocked])

  const expandedStyle: FloatingWidgetStyle =
    state.widgetStyle === 'minimal' ? 'timer' : state.widgetStyle
  const effectiveStyle: FloatingWidgetStyle = state.autoHideOnHover
    ? (!isLocked && (hovered || menuOpen || dragging) ? expandedStyle : 'minimal')
    : state.widgetStyle
  const isMinimal = effectiveStyle === 'minimal'
  const useNativeDrag = standalone && !isMinimal && !isLocked && !window.electronAPI?.isTauri
  const isBreak = state.mode === 'break'
  const isFocusLive = state.active && !isBreak && !state.paused
  const isPaused = state.active && state.paused
  const focusTaskIdSet = new Set(state.focusTaskIds ?? (state.focusTaskId ? [state.focusTaskId] : []))
  const activeLabelLower = state.active && state.mode === 'focus' ? state.label.trim().toLowerCase() : ''
  const isEventAlreadyFocusing = (ev: { type: string; title: string; taskId?: number }) => {
    if (ev.type === 'break') return state.active && isBreak
    if (!state.active || isBreak) return false
    if (ev.taskId !== undefined && focusTaskIdSet.has(ev.taskId)) return true
    const evTitle = ev.title.trim().toLowerCase()
    return Boolean(evTitle && activeLabelLower && activeLabelLower === evTitle)
  }
  const endingSoonPrompt = state.active && !isBreak && !state.paused && state.endingSoonPrompt
    ? state.endingSoonPrompt
    : null
  const completedPrompt = !state.active && state.completedPrompt ? state.completedPrompt : null
  const breakCompletedPrompt = !state.active && !completedPrompt && state.continuousMode && state.breakCompletedPrompt
    ? state.breakCompletedPrompt
    : null
  const upcoming = state.upcomingEvent
    && state.upcomingEvent.id !== dismissedEventId
    && !isEventAlreadyFocusing(state.upcomingEvent)
    ? state.upcomingEvent
    : null
  const todos = state.todos ?? []
  const totalTodoCount = state.totalTodoCount ?? todos.length
  const scheduleEvents = state.scheduleEvents ?? []
  const totalScheduleCount = state.totalScheduleCount ?? scheduleEvents.length
  const showTodoPanel = Boolean(state.showTodos) && !menuOpen && !isMinimal
  const showSchedulePanel = Boolean(state.showSchedule) && !menuOpen && !isMinimal
  const bothPanelsOpen = showTodoPanel && showSchedulePanel

  useLayoutEffect(() => {
    const el = pillRef.current
    if (!el) return
    const sync = () => {
      const w = Math.max(44, Math.round(el.offsetWidth))
      const h = Math.max(44, Math.round(el.offsetHeight))
      setPillSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [effectiveStyle, scaleDraft])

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
    const FIXED_OPEN_W = Math.round(276 * scaleFactor)
    const syncHitRects = () => {
      if (!window.electronAPI?.setFloatingHitRects) return
      const rects: FloatingHitRect[] = []
      for (const node of Array.from(stackEl.children)) {
        if (!(node instanceof HTMLElement)) continue
        const br = node.getBoundingClientRect()
        if (br.width <= 0 || br.height <= 0) continue
        const rawRadius = parseFloat(window.getComputedStyle(node).borderTopLeftRadius) || 0
        const radius = Math.min(rawRadius * scaleFactor, br.width * 0.5, br.height * 0.5)
        rects.push({
          x: Math.round(br.left * 10) / 10,
          y: Math.round(br.top * 10) / 10,
          width: Math.round(br.width * 10) / 10,
          height: Math.round(br.height * 10) / 10,
          radius: Math.round(radius * 10) / 10,
        })
      }
      const sig = rects.map((r) => `${r.x},${r.y},${r.width},${r.height},${r.radius}`).join('|')
      if (sig === lastHitRectsSigRef.current) return
      lastHitRectsSigRef.current = sig
      window.electronAPI.setFloatingHitRects(rects)
    }
    const syncWindowSize = () => {
      const r = stackEl.getBoundingClientRect()
      const measuredW = Math.ceil(r.width) + 28
      const targetW = isMinimal && !menuOpen && !upcoming && !completedPrompt && !endingSoonPrompt && !breakCompletedPrompt && !showTodoPanel && !showSchedulePanel
        ? Math.max(Math.round(72 * scaleFactor), measuredW)
        : Math.max(FIXED_OPEN_W, measuredW)
      const targetH = Math.max(Math.round(74 * scaleFactor), Math.ceil(r.height) + 30)
      syncHitRects()
      if (lastWindowSizeRef.current.w === targetW && lastWindowSizeRef.current.h === targetH) return
      lastWindowSizeRef.current = { w: targetW, h: targetH }
      window.electronAPI?.resizeFloatingWindow?.(targetW, targetH)?.then((nextAlign) => {
        if (nextAlign === 'left' || nextAlign === 'right') onAlignChangeRef.current?.(nextAlign)
        window.requestAnimationFrame(syncHitRects)
      }).catch(() => { /* ignore */ })
    }
    syncWindowSize()
    const ro = new ResizeObserver(syncWindowSize)
    ro.observe(stackEl)
    ro.observe(document.documentElement)
    return () => ro.disconnect()
  }, [
    standalone, align, menuOpen, effectiveStyle, scaleFactor,
    Boolean(upcoming), Boolean(completedPrompt), completedPrompt?.sessionId,
    Boolean(endingSoonPrompt), endingSoonPrompt?.promptKey,
    Boolean(breakCompletedPrompt), breakCompletedPrompt?.completedAt,
    Boolean(media?.hasSession),
    showTodoPanel, todos.length, totalTodoCount,
    showSchedulePanel, scheduleEvents.length, totalScheduleCount,
  ])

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
  const strokeTone = isBreak || completedPrompt
    ? 'var(--green)'
    : endingSoonPrompt || state.overdueBreak
      ? 'var(--amber)'
      : breakCompletedPrompt
        ? 'var(--accent)'
        : isPaused
          ? 'var(--text-faint)'
          : 'var(--accent)'

  const orbTone = isBreak || completedPrompt
    ? 'break'
    : endingSoonPrompt || state.overdueBreak
      ? 'amber'
      : breakCompletedPrompt
        ? 'active'
        : isPaused
          ? 'paused'
          : isFocusLive
            ? 'active'
            : 'idle'

  const emblemIcon: 'clock' | 'coffee' | 'check' = isBreak
    ? 'coffee'
    : completedPrompt
      ? 'check'
      : 'clock'

  const breakShortTag = state.label.includes('长') ? '长休' : '短休'

  const shortStatus = isBreak
    ? breakShortTag
    : state.active
      ? state.paused
        ? '已暂停'
        : state.label
      : completedPrompt
        ? (completedPrompt.status === 'completed' ? '已完成' : '已记录')
        : breakCompletedPrompt
          ? '待继续'
          : state.overdueBreak
            ? '该休息了'
            : '待机'

  const todayText = state.todayFocusSec > 0 ? fmtDurationShort(state.todayFocusSec) : '0m'
  const goalText = `${Math.round(state.dailyFocusGoalMin / 60 * 10) / 10}h`
  const rx = Math.max(0, (pillSize.h - 2) / 2)

  const stackStyle = {
    '--glass-alpha-float-dark': floatAlpha.floatDark,
    '--glass-alpha-float-light': floatAlpha.floatLight,
    zoom: scaleFactor,
  } as CSSProperties

  return (
    <div
      ref={stackRef}
      className={`rize-stack ${standalone ? 'standalone' : ''} ${isLocked ? 'locked' : ''}`}
      style={stackStyle}
      onPointerEnter={!standalone && !isLocked && state.autoHideOnHover ? () => {
        clearHoverLeaveTimer()
        setHovered(true)
      } : undefined}
      onPointerLeave={!standalone && !isLocked && state.autoHideOnHover ? () => {
        clearHoverLeaveTimer()
        hoverLeaveTimerRef.current = window.setTimeout(() => {
          hoverLeaveTimerRef.current = null
          if (!draggingRef.current && !menuOpenRef.current) setHovered(false)
        }, 280)
      } : undefined}
    >
      <div
        ref={pillRef}
        className={`rize-pill ${effectiveStyle} ${isBreak ? 'break-mode' : ''} ${useNativeDrag ? 'native-drag' : ''} ${!isMinimal ? 'has-menu-btn' : ''} ${dragging ? 'dragging' : ''} ${state.overdueBreak ? 'overdue' : ''} ${isLocked ? 'locked' : ''}`}
        role={isLocked ? undefined : 'button'}
        tabIndex={isLocked ? -1 : 0}
        aria-expanded={isLocked ? undefined : menuOpen}
        aria-label={isLocked ? 'TimeRecoder 悬浮计时窗（已锁定穿透）' : 'TimeRecoder 悬浮计时窗'}
        data-tauri-drag-region={useNativeDrag ? '' : undefined}
        onContextMenu={standalone && !isLocked ? (e) => {
          e.preventDefault()
          setMenuOpen((v) => !v)
        } : undefined}
        onPointerDown={isLocked
          ? undefined
          : useNativeDrag
            ? (e) => {
                if (e.button === 0 && window.electronAPI?.startNativeDrag) {
                  window.electronAPI.startNativeDrag()
                }
              }
            : onPillPointerDown}
        onKeyDown={isLocked
          ? undefined
          : (e) => {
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

        <RizeEmblem pct={borderPct} tone={orbTone} icon={emblemIcon} />

        {effectiveStyle === 'timer' && (
          <div className="rize-content">
            <span className="rize-clock tabular">{state.timeText}</span>
            <span className="rize-divider" aria-hidden="true" />
            {isBreak ? (
              <span className="rize-break-tag">{breakShortTag}</span>
            ) : (
              <span className="rize-sub truncate">{shortStatus}</span>
            )}
          </div>
        )}

        {effectiveStyle === 'work-hours' && (
          <div className="rize-content">
            <span className="rize-clock tabular">{isBreak ? state.timeText : todayText}</span>
            {isBreak ? (
              <span className="rize-break-tag">{breakShortTag}</span>
            ) : (
              <span className="rize-pct tabular">{state.todayGoalPct}%</span>
            )}
          </div>
        )}

        {effectiveStyle === 'expanded' && (
          <div className="rize-content">
            <span className="rize-clock tabular">{state.timeText}</span>
            <span className="rize-divider" aria-hidden="true" />
            {isBreak ? (
              <span className="rize-break-tag">{breakShortTag}</span>
            ) : (
              <>
                <span className="rize-work-inline tabular">{todayText}</span>
                <span className="rize-pct tabular">{state.todayGoalPct}%</span>
              </>
            )}
          </div>
        )}

        {!isMinimal && (
          isLocked ? (
            <span
              className="rize-lock-badge"
              aria-label="悬浮窗已锁定（鼠标穿透，按 Ctrl+Shift+L 解锁）"
              title="已锁定（按 Ctrl+Shift+L 解锁）"
            >
              <Lock size={11} strokeWidth={2.1} />
            </span>
          ) : (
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
          )
        )}

        {isMinimal && isLocked && (
          <span className="rize-minimal-lock-pip" aria-hidden="true">
            <Lock size={8} strokeWidth={2.4} />
          </span>
        )}
      </div>

      {endingSoonPrompt && !menuOpen && (() => {
        const mins = Math.floor(endingSoonPrompt.remainingSec / 60)
        const secs = endingSoonPrompt.remainingSec % 60
        const remText = `${mins}:${String(secs).padStart(2, '0')}`
        return (
          <div className="rize-complete-card rize-extend-card" role="status" aria-label="专注即将结束，询问是否延时">
            <div className="rize-complete-head">
              <div className="rize-complete-title-row">
                <Clock size={13} className="rize-extend-icon" aria-hidden="true" />
                <span className="rize-complete-title">即将结束</span>
                <span className="rize-extend-badge tabular">剩 {remText}</span>
              </div>
              {!isLocked && (
                <button
                  type="button"
                  className="rize-upcoming-dismiss"
                  aria-label="无需延时"
                  title="无需延时，按原计划结束"
                  onClick={() => onCmd({ type: 'dismiss-ending-soon', promptKey: endingSoonPrompt.promptKey })}
                >
                  <X size={11} />
                </button>
              )}
            </div>
            <div className="rize-complete-sub truncate">
              是否需要延长本次专注？
            </div>
            <div className="rize-extend-actions">
              {([5, 10, 15] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`rize-complete-btn tabular ${m === 5 ? 'primary' : ''}`}
                  title={`延长 ${m} 分钟`}
                  onClick={() => onCmd({ type: 'extend', minutes: m })}
                >
                  +{m}m
                </button>
              ))}
            </div>
            {isLocked ? (
              <div className="rize-complete-lock-hint">
                已锁定穿透 · 按 Ctrl+Shift+L 解锁后可点选
              </div>
            ) : (
              <button
                type="button"
                className="rize-extend-skip"
                onClick={() => onCmd({ type: 'dismiss-ending-soon', promptKey: endingSoonPrompt.promptKey })}
              >
                无需延时，到点提醒我休息
              </button>
            )}
          </div>
        )
      })()}

      {!endingSoonPrompt && completedPrompt && !menuOpen && (
        <div className="rize-complete-card" role="status" aria-label="本轮专注已完成，选择休息">
          <div className="rize-complete-head">
            <div className="rize-complete-title-row">
              <CheckCircle2 size={13.5} className="rize-complete-icon" aria-hidden="true" />
              <span className="rize-complete-title">
                {completedPrompt.status === 'completed'
                  ? (state.continuousMode ? '专注完成 · 确认休息' : '本轮专注已完成')
                  : '本轮专注已记录'}
              </span>
              <span className="rize-complete-dur tabular">
                {fmtDurationShort(completedPrompt.durationSec)}
              </span>
            </div>
            {!isLocked && (
              <button
                type="button"
                className="rize-upcoming-dismiss"
                aria-label="忽略休息提醒"
                title="稍后再说"
                onClick={() => onCmd({ type: 'dismiss-completed' })}
              >
                <X size={11} />
              </button>
            )}
          </div>
          <div className="rize-complete-sub truncate" title={completedPrompt.taskTitle}>
            {completedPrompt.taskTitle
              ? (completedPrompt.taskCount > 1
                  ? `${completedPrompt.taskTitle} 等 ${completedPrompt.taskCount} 项 · 休息一下吧`
                  : `${completedPrompt.taskTitle} · 休息一下吧`)
              : '选择短休或长休，恢复专注状态'}
          </div>
          <div className="rize-complete-actions">
            <button
              type="button"
              className={`rize-complete-btn tabular ${completedPrompt.recommendedBreak === 'short' ? 'primary' : ''}`}
              title={`开始 ${completedPrompt.shortBreakMin} 分钟短休息`}
              onClick={() => onCmd({ type: 'start-break', kind: 'short' })}
            >
              <Coffee size={11} strokeWidth={2} />
              <span>短休 {completedPrompt.shortBreakMin}m</span>
            </button>
            <button
              type="button"
              className={`rize-complete-btn tabular ${completedPrompt.recommendedBreak === 'long' ? 'primary' : ''}`}
              title={
                completedPrompt.recommendedBreak === 'long'
                  ? `已完成多轮专注，推荐 ${completedPrompt.longBreakMin} 分钟长休息`
                  : `开始 ${completedPrompt.longBreakMin} 分钟长休息`
              }
              onClick={() => onCmd({ type: 'start-break', kind: 'long' })}
            >
              <span>长休 {completedPrompt.longBreakMin}m</span>
            </button>
          </div>
          {isLocked ? (
            <div className="rize-complete-lock-hint">
              已锁定穿透 · 按 Ctrl+Shift+L 解锁后可点选
            </div>
          ) : state.continuousMode ? (
            <button
              type="button"
              className="rize-extend-skip"
              onClick={() => onCmd({ type: 'confirm-next-focus' })}
            >
              跳过休息，直接继续下一轮专注
            </button>
          ) : null}
        </div>
      )}

      {!endingSoonPrompt && !completedPrompt && breakCompletedPrompt && !menuOpen && (
        <div className="rize-complete-card rize-next-focus-card" role="status" aria-label="休息已结束，确认开始下一轮专注">
          <div className="rize-complete-head">
            <div className="rize-complete-title-row">
              <Repeat size={13} className="rize-next-focus-icon" aria-hidden="true" />
              <span className="rize-complete-title">休息结束 · 确认专注</span>
              <span className="rize-next-focus-badge">持续循环</span>
            </div>
            {!isLocked && (
              <button
                type="button"
                className="rize-upcoming-dismiss"
                aria-label="结束本轮循环"
                title="暂不继续，结束本轮循环"
                onClick={() => onCmd({ type: 'dismiss-break-completed' })}
              >
                <X size={11} />
              </button>
            )}
          </div>
          <div className="rize-complete-sub truncate" title={breakCompletedPrompt.nextTaskTitle}>
            {breakCompletedPrompt.nextTaskTitle
              ? `下一轮：${breakCompletedPrompt.nextTaskTitle} · ${breakCompletedPrompt.nextFocusMin}m`
              : `准备好进入下一轮 ${breakCompletedPrompt.nextFocusMin} 分钟专注了吗？`}
          </div>
          <div className="rize-complete-actions">
            <button
              type="button"
              className="rize-complete-btn primary tabular"
              title={`确认开始 ${breakCompletedPrompt.nextFocusMin} 分钟专注`}
              onClick={() => onCmd({ type: 'confirm-next-focus' })}
            >
              <Play size={10.5} fill="currentColor" />
              <span>确认专注 {breakCompletedPrompt.nextFocusMin}m</span>
            </button>
            <button
              type="button"
              className="rize-complete-btn tabular"
              title="再多休息 5 分钟"
              onClick={() => onCmd({ type: 'start-break', kind: 'short', plannedMin: 5 })}
            >
              <span>再休 5m</span>
            </button>
          </div>
          {isLocked && (
            <div className="rize-complete-lock-hint">
              已锁定穿透 · 按 Ctrl+Shift+L 解锁后可点选
            </div>
          )}
        </div>
      )}

      {!endingSoonPrompt && !completedPrompt && !breakCompletedPrompt && upcoming && !menuOpen && (() => {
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

      {showSchedulePanel && (
        <div className={`rize-todo-card rize-schedule-card ${bothPanelsOpen ? 'compact' : ''}`} role="region" aria-label="悬浮今日日程">
          <div className="rize-todo-head">
            <div className="rize-todo-head-left">
              <CalendarDays size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>今日日程</span>
              <span className="rize-todo-count tabular">{totalScheduleCount}</span>
            </div>
            <div className="rize-todo-head-actions">
              <button
                type="button"
                className="rize-todo-icon-btn"
                title="打开日程安排"
                aria-label="打开日程安排"
                onClick={() => onCmd({ type: 'open-schedule' })}
              >
                <ArrowUpRight size={12} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className="rize-todo-icon-btn"
                title="隐藏今日日程"
                aria-label="隐藏今日日程"
                onClick={() => onCmd({ type: 'set-show-schedule', enabled: false })}
              >
                <X size={11} strokeWidth={1.9} />
              </button>
            </div>
          </div>

          {scheduleEvents.length === 0 ? (
            <div className="rize-todo-empty">
              <span>今日暂无日程</span>
              <button
                type="button"
                className="rize-todo-empty-cta"
                onClick={() => onCmd({ type: 'open-schedule' })}
              >
                去规划
              </button>
            </div>
          ) : (
            <div className="rize-todo-list">
              {scheduleEvents.map((ev) => {
                const isFocusRunning = state.active && state.mode === 'focus'
                const evMins = ev.plannedMin > 0 ? ev.plannedMin : state.defaultMin
                const alreadyActive = isEventAlreadyFocusing(ev)
                const canParallelAdd = isFocusRunning && ev.taskId !== undefined && !focusTaskIdSet.has(ev.taskId)
                return (
                  <div
                    className={`rize-sched-item ${ev.isLive ? 'live' : ''} ${ev.isPast ? 'past' : ''}`}
                    key={ev.id}
                  >
                    <span
                      className={`rize-sched-bar ${ev.isLive ? 'live' : ''}`}
                      style={{ background: ev.color }}
                      aria-hidden="true"
                    />
                    <div className="rize-todo-body">
                      <div className="rize-todo-title truncate" title={ev.title}>{ev.title}</div>
                      <div className="rize-todo-meta">
                        <span className="rize-sched-time tabular">
                          {fmtTime(ev.startAt)}–{fmtTime(ev.endAt)}
                        </span>
                        {ev.isLive && <span className="rize-sched-live-pill">进行中</span>}
                      </div>
                    </div>
                    {!ev.isPast && (
                      alreadyActive ? (
                        <span className="rize-todo-focusing">
                          {ev.type === 'break' ? '休息中' : '专注中'}
                        </span>
                      ) : (
                        <div className="rize-todo-hover-actions">
                          {ev.type === 'break' ? (
                            <button
                              type="button"
                              className="rize-todo-focus-btn"
                              title={`按日程休息（${evMins}m）`}
                              aria-label={`开始休息：${ev.title}`}
                              onClick={() => onCmd({
                                type: 'start-break',
                                kind: 'short',
                                plannedMin: evMins,
                                replaceActive: isFocusRunning,
                              })}
                            >
                              <Coffee size={9.5} strokeWidth={2.2} />
                            </button>
                          ) : ev.type !== 'meeting' ? (
                            <>
                              {canParallelAdd && (
                                <button
                                  type="button"
                                  className="rize-todo-focus-btn"
                                  title="将关联任务加入本轮并行专注"
                                  aria-label={`加入并行专注：${ev.title}`}
                                  onClick={() => onCmd({ type: 'toggle-focus-task', taskId: ev.taskId! })}
                                >
                                  <Plus size={10} strokeWidth={2.4} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="rize-todo-focus-btn"
                                title={isFocusRunning ? `切换专注（${evMins}m）` : `开始专注（${evMins}m）`}
                                aria-label={`专注日程：${ev.title}`}
                                onClick={() => onCmd({
                                  type: 'start',
                                  taskId: ev.taskId,
                                  projectId: ev.projectId,
                                  plannedMin: evMins,
                                  label: ev.taskId === undefined ? ev.title : undefined,
                                  replaceActive: isFocusRunning,
                                })}
                              >
                                <Play size={9} fill="currentColor" style={{ marginLeft: 1 }} />
                              </button>
                            </>
                          ) : null}
                        </div>
                      )
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {totalScheduleCount > scheduleEvents.length && (
            <button
              type="button"
              className="rize-todo-more"
              onClick={() => onCmd({ type: 'open-schedule' })}
            >
              共 {totalScheduleCount} 条今日日程，查看全部
            </button>
          )}
        </div>
      )}

      {showTodoPanel && (
        <div className={`rize-todo-card ${bothPanelsOpen ? 'compact' : ''}`} role="region" aria-label="悬浮待办清单">
          <div className="rize-todo-head">
            <div className="rize-todo-head-left">
              <ListTodo size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>待办</span>
              <span className="rize-todo-count tabular">{totalTodoCount}</span>
            </div>
            <div className="rize-todo-head-actions">
              <button
                type="button"
                className="rize-todo-icon-btn"
                title="打开全部待办"
                aria-label="打开全部待办"
                onClick={() => onCmd({ type: 'open-todos' })}
              >
                <ArrowUpRight size={12} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className="rize-todo-icon-btn"
                title="隐藏待办清单"
                aria-label="隐藏待办清单"
                onClick={() => onCmd({ type: 'set-show-todos', enabled: false })}
              >
                <X size={11} strokeWidth={1.9} />
              </button>
            </div>
          </div>

          {todos.length === 0 ? (
            <div className="rize-todo-empty">
              <span>暂无待办任务</span>
              <button
                type="button"
                className="rize-todo-empty-cta"
                onClick={() => onCmd({ type: 'open-todos' })}
              >
                去添加
              </button>
            </div>
          ) : (
            <div className="rize-todo-list">
              {todos.map((item) => {
                const due = formatFloatingDueBadge(item.dueDate)
                const hasMeta = Boolean(item.projectName || (item.estimatedMin && item.estimatedMin > 0) || due)
                const isFocusRunning = state.active && state.mode === 'focus'
                const focusMinutes = item.estimatedMin && item.estimatedMin > 0 ? item.estimatedMin : state.defaultMin
                return (
                  <div className={`rize-todo-item ${item.isFocusing ? 'focusing' : ''}`} key={item.id}>
                    <button
                      type="button"
                      className={`rize-todo-check prio-${item.priority}`}
                      title="标记完成"
                      aria-label={`完成任务：${item.title}`}
                      onClick={() => onCmd({ type: 'complete-task', taskId: item.id })}
                    >
                      <Check size={9} strokeWidth={2.8} />
                    </button>
                    <div className="rize-todo-body">
                      <div className="rize-todo-title truncate" title={item.title}>{item.title}</div>
                      {hasMeta && (
                        <div className="rize-todo-meta">
                          {item.projectName && (
                            <span className="rize-todo-proj truncate">
                              <i style={{ background: item.projectColor || 'var(--accent)' }} />
                              {item.projectName}
                            </span>
                          )}
                          {item.estimatedMin && item.estimatedMin > 0 ? (
                            <span className="rize-todo-est tabular">{item.estimatedMin}m</span>
                          ) : null}
                          {due && (
                            <span className={`rize-todo-due ${due.tone}`}>{due.label}</span>
                          )}
                        </div>
                      )}
                    </div>
                    {item.isFocusing ? (
                      <button
                        type="button"
                        className="rize-todo-focusing"
                        title="正在本轮专注中，点击移出"
                        aria-label={`移出本轮专注：${item.title}`}
                        onClick={() => onCmd({ type: 'toggle-focus-task', taskId: item.id })}
                      >
                        专注中
                      </button>
                    ) : (
                      <div className="rize-todo-hover-actions">
                        {isFocusRunning && (
                          <button
                            type="button"
                            className="rize-todo-focus-btn"
                            title="加入本轮并行专注"
                            aria-label={`加入并行专注：${item.title}`}
                            onClick={() => onCmd({ type: 'toggle-focus-task', taskId: item.id })}
                          >
                            <Plus size={10} strokeWidth={2.4} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="rize-todo-focus-btn"
                          title={isFocusRunning ? `切换专注（${focusMinutes}m）` : `开始专注（${focusMinutes}m）`}
                          aria-label={`专注任务：${item.title}`}
                          onClick={() => onCmd({
                            type: 'start',
                            taskId: item.id,
                            projectId: item.projectId,
                            plannedMin: focusMinutes,
                            replaceActive: isFocusRunning,
                          })}
                        >
                          <Play size={9} fill="currentColor" style={{ marginLeft: 1 }} />
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {totalTodoCount > todos.length && (
            <button
              type="button"
              className="rize-todo-more"
              onClick={() => onCmd({ type: 'open-todos' })}
            >
              还有 {totalTodoCount - todos.length} 项待办，查看全部
            </button>
          )}
        </div>
      )}

      {menuOpen && (
        <div
          className={`rize-menu ${isBreak ? 'break-mode' : ''}`}
          role="dialog"
          aria-label="悬浮窗快捷控制"
        >
          <div className="rize-menu-head">
            <div className="rize-menu-status">
              <RizeEmblem size="sm" pct={borderPct} tone={orbTone} icon={emblemIcon} />
              <div className="rize-menu-meta">
                <div className="rize-menu-title truncate">
                  {isBreak ? `${state.label}中 · 放松片刻` : state.active ? state.label : '准备开始专注'}
                </div>
                <div className="rize-menu-sub tabular">
                  {isBreak
                    ? `远离屏幕 · 放松双眼与肩颈 · 今日 ${state.todaySessions} 轮`
                    : `今日 ${todayText} / ${goalText} · ${state.todayGoalPct}% · ${state.todaySessions} 轮`}
                </div>
              </div>
            </div>
            <div className="rize-menu-bar">
              <i
                style={{
                  width: `${Math.max(0, Math.min(100, isBreak ? state.progress : state.todayGoalPct))}%`,
                  background: isBreak || state.todayGoalPct >= 100 ? 'var(--green)' : 'var(--accent)',
                }}
              />
            </div>
          </div>

          <div className="rize-menu-controls">
            {isBreak ? (
              <div className="rize-live-row">
                <button className="rize-act-btn" onClick={() => onCmd({ type: 'extend-break', minutes: 5 })}>
                  <Plus size={11} />延长 5m
                </button>
                <button className="rize-act-btn primary" onClick={() => onCmd({ type: 'skip-break' })}>
                  结束休息
                </button>
              </div>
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

          <div className="rize-tune-section" onPointerDown={(e) => e.stopPropagation()}>
            <div className="rize-tune-row">
              <div className="rize-tune-head">
                <span className="rize-menu-label">透明度</span>
                <span className="rize-tune-val tabular">{opacityDraft}%</span>
              </div>
              <input
                type="range"
                className="rize-tune-slider"
                min={MIN_FLOATING_OPACITY}
                max={MAX_FLOATING_OPACITY}
                step={1}
                aria-label="调整悬浮窗透明度"
                value={opacityDraft}
                style={{
                  '--slider-pct': `${Math.round(((opacityDraft - MIN_FLOATING_OPACITY) / (MAX_FLOATING_OPACITY - MIN_FLOATING_OPACITY)) * 100)}%`,
                } as CSSProperties}
                onChange={(e) => previewFloatingOpacity(Number(e.target.value))}
                onPointerUp={(e) => commitFloatingOpacity(Number(e.currentTarget.value))}
                onKeyUp={(e) => commitFloatingOpacity(Number(e.currentTarget.value))}
              />
            </div>

            <div className="rize-tune-row">
              <div className="rize-tune-head">
                <span className="rize-menu-label">大小</span>
                <div className="rize-scale-presets" role="group" aria-label="悬浮窗大小预设">
                  {([
                    [85, '小'],
                    [100, '中'],
                    [120, '大'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`rize-scale-pill ${scaleDraft === val ? 'active' : ''}`}
                      onClick={() => commitFloatingScale(val)}
                    >
                      {label}
                    </button>
                  ))}
                  <span className="rize-tune-val tabular">{scaleDraft}%</span>
                </div>
              </div>
              <input
                type="range"
                className="rize-tune-slider"
                min={MIN_FLOATING_SCALE}
                max={MAX_FLOATING_SCALE}
                step={5}
                aria-label="调整悬浮窗大小"
                value={scaleDraft}
                style={{
                  '--slider-pct': `${Math.round(((scaleDraft - MIN_FLOATING_SCALE) / (MAX_FLOATING_SCALE - MIN_FLOATING_SCALE)) * 100)}%`,
                } as CSSProperties}
                onChange={(e) => previewFloatingScale(Number(e.target.value))}
                onPointerUp={(e) => commitFloatingScale(Number(e.currentTarget.value))}
                onKeyUp={(e) => commitFloatingScale(Number(e.currentTarget.value))}
              />
            </div>
          </div>

          <div className="rize-menu-toggles">
            <button
              className="rize-toggle-row rize-toggle-row-sub"
              title="锁定后悬浮窗完全穿透鼠标点击，不干扰下方应用；按 Ctrl+Shift+L 或右键托盘图标可随时解锁"
              onClick={() => {
                const next = !isLocked
                if (next) setMenuOpen(false)
                onCmd({ type: 'set-locked', enabled: next })
              }}
            >
              <span className="rize-toggle-copy">
                <span className="rize-toggle-main">
                  <Lock size={11.5} strokeWidth={2} aria-hidden="true" />
                  <span>锁定悬浮窗（穿透）</span>
                </span>
                <span className="rize-toggle-sub">穿透点击 · 按 Ctrl+Shift+L 解锁</span>
              </span>
              <span className={`switch sm ${isLocked ? 'on' : ''}`}>
                <span className="switch-knob" />
              </span>
            </button>
            <button
              className="rize-toggle-row rize-toggle-row-sub"
              title="开启后形成专注↔休息手动确认循环，专注到期前 1 分钟自动询问是否延时"
              onClick={() => onCmd({ type: 'set-continuous-mode', enabled: !state.continuousMode })}
            >
              <span className="rize-toggle-copy">
                <span className="rize-toggle-main">
                  <Repeat size={11.5} strokeWidth={2} aria-hidden="true" />
                  <span>持续循环模式</span>
                </span>
                <span className="rize-toggle-sub">到期前 1m 询问延时 · 手动确认切换</span>
              </span>
              <span className={`switch sm ${state.continuousMode ? 'on' : ''}`}>
                <span className="switch-knob" />
              </span>
            </button>
            <button
              className="rize-toggle-row"
              onClick={() => onCmd({ type: 'set-auto-hide', enabled: !state.autoHideOnHover })}
            >
              <span>自动收起（悬停展开）</span>
              <span className={`switch sm ${state.autoHideOnHover ? 'on' : ''}`}>
                <span className="switch-knob" />
              </span>
            </button>
            <button
              className="rize-toggle-row"
              onClick={() => onCmd({ type: 'set-show-todos', enabled: !state.showTodos })}
            >
              <span>显示待办清单</span>
              <span className={`switch sm ${state.showTodos ? 'on' : ''}`}>
                <span className="switch-knob" />
              </span>
            </button>
            <button
              className="rize-toggle-row"
              onClick={() => onCmd({ type: 'set-show-schedule', enabled: !state.showSchedule })}
            >
              <span>显示今日日程</span>
              <span className={`switch sm ${state.showSchedule ? 'on' : ''}`}>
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
      const demoCompleted = params.get('completed') === '1'
      const demoBreak = params.get('break') === '1'
      const demoEnding = params.get('ending') === '1'
      const demoNextFocus = params.get('nextfocus') === '1'
      const demoContinuous = params.get('continuous') === '1' || demoEnding || demoNextFocus
      return {
        ...DEFAULT_FLOATING_STATE,
        active: !demoCompleted && !demoNextFocus,
        paused: false,
        mode: demoBreak ? 'break' : (demoCompleted || demoNextFocus) ? 'idle' : 'focus',
        label: demoBreak ? (params.get('kind') === 'long' ? '长休息' : '短休息') : (demoCompleted || demoNextFocus) ? '准备专注' : '完成专注工作台交互重构',
        timeText: demoBreak ? '04:12' : demoEnding ? '00:52' : (demoCompleted || demoNextFocus) ? '25:00' : '24:18',
        progress: demoBreak ? 16 : demoEnding ? 96.5 : (demoCompleted || demoNextFocus) ? 0 : 42,
        theme,
        accent: 'indigo',
        floatingOpacity: clampFloatingOpacity(params.get('opacity'), DEFAULT_FLOATING_OPACITY),
        floatingScale: clampFloatingScale(params.get('scale'), DEFAULT_FLOATING_SCALE),
        todayFocusSec: 4500,
        dailyFocusGoalMin: 120,
        todayGoalPct: 63,
        todaySessions: 2,
        widgetStyle,
        locked: params.get('locked') === '1',
        continuousMode: demoContinuous,
        endingSoonPrompt: demoEnding
          ? {
              sessionId: 889,
              plannedMin: 25,
              remainingSec: 52,
              promptKey: '889:25',
              label: '完成专注工作台交互重构',
            }
          : null,
        breakCompletedPrompt: demoNextFocus
          ? {
              breakKind: 'short',
              breakPlannedMin: 5,
              completedAt: Date.now(),
              nextFocusMin: 25,
              nextTaskId: 101,
              nextTaskIds: [101],
              nextTaskTitle: '完成专注工作台交互重构',
              nextTaskCount: 1,
            }
          : null,
        completedPrompt: demoCompleted
          ? {
              sessionId: 888,
              durationSec: 1500,
              status: 'completed',
              taskTitle: '完成专注工作台交互重构',
              taskCount: 1,
              shortBreakMin: 5,
              longBreakMin: 15,
              recommendedBreak: params.get('rec') === 'long' ? 'long' : 'short',
              completedAt: Date.now(),
            }
          : null,
        upcomingEvent: params.get('upcoming') === '1'
          ? { id: 1, title: '客户 A 周中同步会', type: 'meeting', plannedMin: 60, startAt: Date.now() + 300_000, minsUntil: 5, isLive: false, color: '#4A8796' }
          : null,
        showTodos: params.get('todos') === '1',
        todos: params.get('todos') === '1'
          ? [
              { id: 101, title: '完成专注工作台交互重构', priority: 'high', status: 'doing', projectId: 1, projectName: '核心产品', projectColor: '#4C7BAE', estimatedMin: 45, dueDate: Date.now(), isFocusing: true },
              { id: 102, title: '整理 Q4 周报关键指标', priority: 'high', status: 'todo', projectId: 2, projectName: '复盘', projectColor: '#508F6B', estimatedMin: 30, dueDate: Date.now() - 86_400_000, isFocusing: false },
              { id: 103, title: '评审悬浮窗 TODO 卡片间距', priority: 'medium', status: 'todo', estimatedMin: 20, dueDate: Date.now() + 86_400_000, isFocusing: false },
              { id: 104, title: '清理本地旧测试备份文件', priority: 'low', status: 'todo', isFocusing: false },
            ]
          : [],
        totalTodoCount: params.get('todos') === '1' ? 6 : 0,
        focusTaskId: params.get('todos') === '1' ? 101 : null,
        focusTaskIds: params.get('todos') === '1' ? [101] : [],
        showSchedule: params.get('schedule') === '1',
        scheduleEvents: params.get('schedule') === '1'
          ? (() => {
              const now = Date.now()
              return [
                { id: 201, title: '上午架构对齐', type: 'meeting' as const, startAt: now - 7_200_000, endAt: now - 3_600_000, plannedMin: 60, color: '#4A8796', isLive: false, isPast: true },
                { id: 202, title: '深度开发：并行专注与悬浮日程', type: 'task' as const, startAt: now - 900_000, endAt: now + 2_700_000, plannedMin: 45, color: '#3F6FA2', taskId: 101, isLive: true, isPast: false },
                { id: 203, title: '下午茶歇', type: 'break' as const, startAt: now + 5_400_000, endAt: now + 6_300_000, plannedMin: 15, color: '#B5894F', isLive: false, isPast: false },
                { id: 204, title: '整理 Q4 周报复盘', type: 'personal' as const, startAt: now + 10_800_000, endAt: now + 14_400_000, plannedMin: 60, color: '#4C8A68', taskId: 102, isLive: false, isPast: false },
              ]
            })()
          : [],
        totalScheduleCount: params.get('schedule') === '1' ? 4 : 0,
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
    applyFloatingOpacityToDom(next.floatingOpacity ?? DEFAULT_FLOATING_OPACITY)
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
        align={align}
        onAlignChange={setAlign}
        onCmd={(cmd) => {
          if (cmd.type === 'set-style') {
            setState((prev) => ({ ...prev, widgetStyle: cmd.style }))
          } else if (cmd.type === 'set-auto-hide') {
            setState((prev) => ({ ...prev, autoHideOnHover: cmd.enabled }))
          } else if (cmd.type === 'set-locked') {
            setState((prev) => ({ ...prev, locked: cmd.enabled }))
          } else if (cmd.type === 'set-show-todos') {
            setState((prev) => ({ ...prev, showTodos: cmd.enabled }))
          } else if (cmd.type === 'set-show-schedule') {
            setState((prev) => ({ ...prev, showSchedule: cmd.enabled }))
          } else if (cmd.type === 'set-floating-opacity') {
            const opacity = clampFloatingOpacity(cmd.opacity)
            setState((prev) => ({ ...prev, floatingOpacity: opacity }))
            applyFloatingOpacityToDom(opacity)
          } else if (cmd.type === 'set-floating-scale') {
            const scale = clampFloatingScale(cmd.scale)
            setState((prev) => ({ ...prev, floatingScale: scale }))
          } else if (cmd.type === 'toggle-focus-task') {
            setState((prev) => {
              const curIds = prev.focusTaskIds ?? (prev.focusTaskId ? [prev.focusTaskId] : [])
              const exists = curIds.includes(cmd.taskId)
              const nextIds = exists ? curIds.filter((id) => id !== cmd.taskId) : [...curIds, cmd.taskId]
              const idSet = new Set(nextIds)
              return {
                ...prev,
                focusTaskId: nextIds[0] ?? null,
                focusTaskIds: nextIds,
                todos: (prev.todos ?? []).map((t) => ({ ...t, isFocusing: idSet.has(t.id) })),
              }
            })
          } else if (cmd.type === 'dismiss-completed' || cmd.type === 'start-break' || cmd.type === 'start') {
            setState((prev) => ({ ...prev, completedPrompt: null, breakCompletedPrompt: null }))
          } else if (cmd.type === 'dismiss-ending-soon' || cmd.type === 'extend') {
            setState((prev) => ({ ...prev, endingSoonPrompt: null }))
          } else if (cmd.type === 'dismiss-break-completed' || cmd.type === 'confirm-next-focus') {
            setState((prev) => ({ ...prev, breakCompletedPrompt: null, completedPrompt: null }))
          } else if (cmd.type === 'set-continuous-mode') {
            setState((prev) => ({
              ...prev,
              continuousMode: cmd.enabled,
              breakCompletedPrompt: cmd.enabled ? prev.breakCompletedPrompt : null,
              endingSoonPrompt: cmd.enabled ? prev.endingSoonPrompt : null,
            }))
          } else if (cmd.type === 'complete-task') {
            setState((prev) => {
              const nextTodos = (prev.todos ?? []).filter((t) => t.id !== cmd.taskId)
              const removed = nextTodos.length !== (prev.todos ?? []).length
              return {
                ...prev,
                todos: nextTodos,
                totalTodoCount: removed ? Math.max(0, (prev.totalTodoCount ?? 0) - 1) : prev.totalTodoCount,
              }
            })
          }
          window.electronAPI?.sendFloatingCommand?.(cmd)
        }}
      />
    </div>
  )
}
