import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { addDays, format, startOfDay } from 'date-fns'
import { zhCN } from 'date-fns/locale'
import {
  CalendarPlus, Check, ChevronLeft, ChevronRight, Download, Eye, EyeOff,
  GripVertical, PanelRightClose, PanelRightOpen, Pencil, Play, Plus, Trash2, Upload,
} from 'lucide-react'
import Modal from '../components/Modal'
import TaskScheduleModal from '../components/TaskScheduleModal'
import { SplitDuration } from '../components/DataVisuals'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { downloadIcs, eventIdentity, parseIcs } from '../domain/ics'
import { calcCenteredSlotStartMin, calcEventFocusMinutes } from '../domain/scheduleTrigger'
import {
  clampTaskDurationMin,
  findConflictingEvents,
  findRecommendedSlot,
  selectUnscheduledTasks,
} from '../domain/taskScheduling'
import { CATEGORY_LABEL, fmtDurationShort, fmtTime } from '../domain/time'
import type { CalendarEvent, EventType, Task } from '../types'

const TYPE_META: Record<EventType, { label: string; color: string; bg: string }> = {
  meeting: { label: '会议', color: 'var(--cat-meeting)', bg: 'var(--blue-soft)' },
  task: { label: '任务', color: 'var(--accent)', bg: 'var(--accent-soft)' },
  personal: { label: '个人', color: 'var(--cat-learning)', bg: 'var(--green-soft)' },
  break: { label: '休息', color: 'var(--amber)', bg: 'var(--amber-soft)' },
}

const HOURS = Array.from({ length: 24 }, (_, i) => i)
const ROW_HEIGHT = 52
const PX_PER_MIN = ROW_HEIGHT / 60
const TIMELINE_HEIGHT = 24 * ROW_HEIGHT
const MIN_BLOCK_HEIGHT = 28
const SNAP_MIN = 5
const DEFAULT_CREATE_MIN = 60
const CREATE_SNAP_MIN = 15

interface DragState {
  id: number
  mode: 'move' | 'resize'
  startY: number
  deltaMin: number
  startAt: number
  endAt: number
}

interface TrayDragState {
  task: Task
  durMin: number
  startX: number
  startY: number
  clientX: number
  clientY: number
  active: boolean
  dropStartMin: number | null
  hasConflict: boolean
}

interface LaidOutEvent {
  event: CalendarEvent
  lane: number
  laneCount: number
}

function layoutDayEvents(list: CalendarEvent[]): LaidOutEvent[] {
  const result: LaidOutEvent[] = []
  let cluster: LaidOutEvent[] = []
  let lanes: number[] = []
  let clusterEnd = Number.NEGATIVE_INFINITY

  const flush = () => {
    for (const item of cluster) item.laneCount = lanes.length
    cluster = []
    lanes = []
    clusterEnd = Number.NEGATIVE_INFINITY
  }

  for (const event of list) {
    if (cluster.length > 0 && event.startAt >= clusterEnd) flush()
    let lane = lanes.findIndex((end) => end <= event.startAt)
    if (lane < 0) { lane = lanes.length; lanes.push(event.endAt) }
    else lanes[lane] = event.endAt
    clusterEnd = Math.max(clusterEnd, event.endAt)
    const item: LaidOutEvent = { event, lane, laneCount: 1 }
    cluster.push(item)
    result.push(item)
  }
  flush()
  return result
}

const emptyEvent = (dayTs: number): CalendarEvent => ({
  title: '',
  type: 'task',
  startAt: startOfDay(dayTs).getTime() + 9 * 3600_000,
  endAt: startOfDay(dayTs).getTime() + 10 * 3600_000,
})

export default function SchedulePage() {
  const events = useStore((s) => s.events)
  const entries = useStore((s) => s.entries)
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const focus = useStore((s) => s.focus)
  const addEvent = useStore((s) => s.addEvent)
  const addEvents = useStore((s) => s.addEvents)
  const updateEvent = useStore((s) => s.updateEvent)
  const deleteEvent = useStore((s) => s.deleteEvent)
  const restoreEvent = useStore((s) => s.restoreEvent)
  const completeTask = useStore((s) => s.completeTask)
  const startFocus = useStore((s) => s.startFocus)
  const route = useUIStore((s) => s.route)
  const navigate = useUIStore((s) => s.navigate)

  const [day, setDay] = useState(() =>
    route.type === 'schedule' && typeof route.day === 'number'
      ? startOfDay(route.day).getTime()
      : startOfDay(Date.now()).getTime(),
  )
  const [view, setView] = useState<'day' | '3day' | 'week'>('day')
  const [showActual, setShowActual] = useState(true)
  const [showTray, setShowTray] = useState(true)
  const [editing, setEditing] = useState<CalendarEvent | null>(null)
  const [schedulingTask, setSchedulingTask] = useState<Task | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [trayDrag, setTrayDrag] = useState<TrayDragState | null>(null)
  const [now, setNow] = useState(Date.now())
  const [importPreview, setImportPreview] = useState<CalendarEvent[] | null>(null)
  const [importSkipped, setImportSkipped] = useState(0)
  const [hoverMin, setHoverMin] = useState<number | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const trayDragRef = useRef<TrayDragState | null>(null)

  useEffect(() => {
    if (route.type === 'schedule' && typeof route.day === 'number') {
      setDay(startOfDay(route.day).getTime())
      setView('day')
    }
  }, [route])

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  // 初次进入滚动至当前时刻前 2 小时或 07:30
  useEffect(() => {
    if (view !== 'day' || !scrollRef.current) return
    const h = new Date().getHours()
    const targetHour = h >= 8 && h <= 21 ? Math.max(0, h - 2) : 7.5
    scrollRef.current.scrollTop = targetHour * ROW_HEIGHT
  }, [view])

  const dayStart = startOfDay(day).getTime()
  const dayEnd = dayStart + 86400_000
  const isViewingToday = dayStart === startOfDay(now).getTime()

  const dayEvents = useMemo(
    () => events.filter((e) => e.startAt < dayEnd && e.endAt > dayStart).sort((a, b) => a.startAt - b.startAt),
    [events, dayStart, dayEnd],
  )
  const visibleEvents = useMemo(() => layoutDayEvents(dayEvents), [dayEvents])

  const dayEntries = useMemo(
    () => entries.filter((e) => e.startAt >= dayStart && e.startAt < dayEnd && e.durationSec > 0),
    [entries, dayStart, dayEnd],
  )

  const unscheduledTasks = useMemo(
    () => selectUnscheduledTasks(tasks, events, now, 24),
    [tasks, events, now],
  )

  const totalPlannedMin = dayEvents.reduce((s, e) => s + Math.max(0, (e.endAt - e.startAt) / 60_000), 0)

  const typeBreakdown = useMemo(() => {
    const order: EventType[] = ['task', 'meeting', 'personal', 'break']
    const total = Math.max(1, totalPlannedMin)
    return order.map((type) => {
      const min = dayEvents
        .filter((e) => e.type === type)
        .reduce((s, e) => s + Math.max(0, (e.endAt - e.startAt) / 60_000), 0)
      return { type, min, pct: (min / total) * 100 }
    }).filter((item) => item.min > 0)
  }, [dayEvents, totalPlannedMin])

  const freeSlots = useMemo(() => {
    const winStart = dayStart + 9 * 3600_000
    const winEnd = dayStart + 21 * 3600_000
    const merged: { start: number; end: number }[] = []
    for (const ev of dayEvents) {
      const s = Math.max(winStart, ev.startAt)
      const e = Math.min(winEnd, ev.endAt)
      if (e <= s) continue
      const last = merged[merged.length - 1]
      if (last && s <= last.end) last.end = Math.max(last.end, e)
      else merged.push({ start: s, end: e })
    }
    const gaps: { start: number; end: number; durMin: number }[] = []
    let cursor = winStart
    for (const seg of merged) {
      if (seg.start - cursor >= 30 * 60_000) {
        gaps.push({ start: cursor, end: seg.start, durMin: Math.round((seg.start - cursor) / 60_000) })
      }
      cursor = Math.max(cursor, seg.end)
    }
    if (winEnd - cursor >= 30 * 60_000) {
      gaps.push({ start: cursor, end: winEnd, durMin: Math.round((winEnd - cursor) / 60_000) })
    }
    return gaps.slice(0, 3)
  }, [dayEvents, dayStart])

  const multiDays = useMemo(() => {
    if (view === '3day') return [0, 1, 2].map((i) => addDays(day, i))
    const dow = (new Date(day).getDay() + 6) % 7
    return Array.from({ length: 7 }, (_, i) => addDays(day, i - dow))
  }, [day, view])

  useEffect(() => { dragRef.current = drag }, [drag])
  useEffect(() => { trayDragRef.current = trayDrag }, [trayDrag])

  useEffect(() => {
    if (!trayDrag) return
    const onMove = (e: PointerEvent) => {
      const cur = trayDragRef.current
      if (!cur) return
      const moved = cur.active || Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY) > 5
      if (!moved) return

      let dropStartMin: number | null = null
      let hasConflict = false
      const scrollEl = scrollRef.current
      const trackEl = trackRef.current
      if (scrollEl && trackEl) {
        const sRect = scrollEl.getBoundingClientRect()
        if (e.clientX >= sRect.left && e.clientX <= sRect.right && e.clientY >= sRect.top && e.clientY <= sRect.bottom) {
          if (e.clientY - sRect.top < 42) scrollEl.scrollTop -= 14
          else if (sRect.bottom - e.clientY < 42) scrollEl.scrollTop += 14
          const tRect = trackEl.getBoundingClientRect()
          if (e.clientX >= tRect.left - 24 && e.clientX <= tRect.right + 12) {
            const min = calcCenteredSlotStartMin(
              e.clientY - tRect.top,
              PX_PER_MIN,
              cur.durMin,
              CREATE_SNAP_MIN,
            )
            dropStartMin = min
            const s = dayStart + min * 60_000
            const en = Math.min(dayEnd, s + cur.durMin * 60_000)
            hasConflict = findConflictingEvents(dayEvents, s, en).length > 0
          }
        }
      }

      const next: TrayDragState = {
        ...cur,
        clientX: e.clientX,
        clientY: e.clientY,
        active: true,
        dropStartMin,
        hasConflict,
      }
      trayDragRef.current = next
      setTrayDrag(next)
    }

    const onUp = async () => {
      const cur = trayDragRef.current
      trayDragRef.current = null
      setTrayDrag(null)
      if (!cur) return
      if (!cur.active) {
        setSchedulingTask(cur.task)
        return
      }
      if (cur.dropStartMin === null) return
      const startAt = dayStart + cur.dropStartMin * 60_000
      const endAt = Math.min(dayEnd, startAt + cur.durMin * 60_000)
      const createdId = await addEvent({
        title: cur.task.title,
        type: 'task',
        taskId: cur.task.id,
        projectId: cur.task.projectId,
        startAt,
        endAt,
      })
      showToast(
        `已将「${cur.task.title}」排入 ${fmtTime(startAt)}–${fmtTime(endAt)}${cur.hasConflict ? '（与已有日程重叠）' : ''}`,
        {
          variant: cur.hasConflict ? 'warning' : 'success',
          action: { label: '撤销', onClick: () => void deleteEvent(createdId) },
        },
      )
    }

    const onCancel = () => {
      trayDragRef.current = null
      setTrayDrag(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [trayDrag !== null, dayStart, dayEnd, dayEvents, addEvent, deleteEvent])

  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent) => {
      const cur = dragRef.current
      if (!cur) return
      const deltaMin = Math.round(((e.clientY - cur.startY) / ROW_HEIGHT) * 60 / SNAP_MIN) * SNAP_MIN
      if (deltaMin === cur.deltaMin) return
      const next = { ...cur, deltaMin }
      dragRef.current = next
      setDrag(next)
    }
    const onUp = async () => {
      const cur = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (!cur || cur.deltaMin === 0) return
      const shift = cur.deltaMin * 60_000
      const isResize = cur.mode === 'resize'
      const startAt = isResize ? cur.startAt : Math.max(dayStart, Math.min(dayEnd - 15 * 60_000, cur.startAt + shift))
      const endAt = isResize
        ? Math.min(dayEnd, Math.max(cur.startAt + 15 * 60_000, cur.endAt + shift))
        : Math.min(dayEnd, cur.endAt + shift)
      if (startAt === cur.startAt && endAt === cur.endAt) return
      await updateEvent(cur.id, { startAt, endAt })
      showToast(isResize ? '日程时长已调整' : '日程时间已调整')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [drag, dayStart, dayEnd, updateEvent])

  const beginDrag = (e: ReactPointerEvent<HTMLDivElement>, ev: CalendarEvent, forceResize = false) => {
    if (e.button !== 0 || !ev.id || (e.target as HTMLElement).closest('button')) return
    const rect = e.currentTarget.getBoundingClientRect()
    const mode = forceResize || e.clientY > rect.bottom - 9 ? 'resize' : 'move'
    const next: DragState = { id: ev.id, mode, startY: e.clientY, deltaMin: 0, startAt: ev.startAt, endAt: ev.endAt }
    dragRef.current = next
    setDrag(next)
    e.preventDefault()
    e.stopPropagation()
  }

  const createAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.ev-block')) return
    const rect = e.currentTarget.getBoundingClientRect()
    const minutes = calcCenteredSlotStartMin(
      e.clientY - rect.top,
      PX_PER_MIN,
      DEFAULT_CREATE_MIN,
      CREATE_SNAP_MIN,
    )
    const next = emptyEvent(day)
    next.startAt = dayStart + minutes * 60_000
    next.endAt = Math.min(dayEnd, next.startAt + DEFAULT_CREATE_MIN * 60_000)
    setEditing(next)
  }

  const quickScheduleTask = async (t: Task) => {
    const durMin = clampTaskDurationMin(t.estimatedMin, 60)
    const rec = findRecommendedSlot(events, dayStart, durMin, { now: Date.now() })
    if (rec.hasConflict) {
      setSchedulingTask(t)
      showToast('当日暂未找到完全空闲的时段，请手动微调时间', { variant: 'warning' })
      return
    }
    const createdId = await addEvent({
      title: t.title,
      type: 'task',
      taskId: t.id,
      projectId: t.projectId,
      startAt: rec.startAt,
      endAt: rec.endAt,
    })
    showToast(`已将「${t.title}」安排到 ${fmtTime(rec.startAt)}–${fmtTime(rec.endAt)}`, {
      variant: 'success',
      action: { label: '撤销', onClick: () => void deleteEvent(createdId) },
    })
  }

  const beginTrayDrag = (e: ReactPointerEvent<HTMLDivElement>, t: Task) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    const durMin = clampTaskDurationMin(t.estimatedMin, 60)
    const next: TrayDragState = {
      task: t,
      durMin,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      active: false,
      dropStartMin: null,
      hasConflict: false,
    }
    trayDragRef.current = next
    setTrayDrag(next)
    e.preventDefault()
  }

  const handleDeleteEvent = async (ev: CalendarEvent) => {
    if (!ev.id) return
    const snapshot = await deleteEvent(ev.id)
    showToast(`已删除「${ev.title}」`, {
      action: snapshot ? { label: '撤销', onClick: () => restoreEvent(snapshot) } : undefined,
    })
  }

  const save = async () => {
    if (!editing || !editing.title.trim()) {
      showToast('请填写日程标题', { variant: 'warning' })
      return
    }
    if (editing.endAt <= editing.startAt) {
      showToast('结束时间需晚于开始时间', { variant: 'warning' })
      return
    }
    if (editing.id) await updateEvent(editing.id, editing)
    else await addEvent(editing)
    setEditing(null)
    showToast('日程已保存', { variant: 'success' })
  }

  const beginFocus = async (ev: CalendarEvent) => {
    if (focus) {
      navigate({ type: 'focus' })
      showToast('当前已有进行中的专注', { variant: 'warning' })
      return
    }
    const mins = calcEventFocusMinutes(ev, Date.now(), 25)
    await startFocus({
      mode: 'countdown',
      plannedMin: mins,
      taskId: ev.taskId,
      projectId: ev.projectId,
      customLabel: ev.taskId === undefined ? ev.title : undefined,
    })
    navigate({ type: 'focus' })
    showToast(`已按日程开始 ${mins} 分钟专注`, { variant: 'success' })
  }

  const handleIcsFile = async (file?: File) => {
    if (!file) return
    try {
      const parsed = parseIcs(await file.text())
      const seen = new Set(events.map(eventIdentity))
      const unique: CalendarEvent[] = []
      let skipped = 0
      for (const item of parsed) {
        const key = eventIdentity(item)
        if (seen.has(key)) { skipped++; continue }
        seen.add(key)
        unique.push(item)
      }
      setImportSkipped(skipped)
      if (!unique.length) showToast('没有可导入的新日程')
      else setImportPreview(unique)
    } catch {
      showToast('无法解析该 .ics 文件', { variant: 'danger' })
    }
  }

  const exportCurrent = () => {
    const start = view === 'day' ? dayStart : startOfDay(multiDays[0]).getTime()
    const end = view === 'day' ? dayEnd : startOfDay(multiDays[multiDays.length - 1]).getTime() + 86400_000
    const list = events.filter((e) => e.startAt >= start && e.startAt < end).sort((a, b) => a.startAt - b.startAt)
    if (!list.length) { showToast('当前视图没有日程可导出', { variant: 'warning' }); return }
    downloadIcs(list, `timerecoder-${view}-${format(day, 'yyyy-MM-dd')}.ics`)
    showToast(`已导出 ${list.length} 条日程`, { variant: 'success' })
  }

  const nowTop = ((now - dayStart) / 60_000) * PX_PER_MIN

  return (
    <div className="page-container wide">
      <div className="toolbar">
        <div className="segmented">
          <button className={view === 'day' ? 'active' : ''} onClick={() => setView('day')}>日</button>
          <button className={view === '3day' ? 'active' : ''} onClick={() => setView('3day')}>3日</button>
          <button className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>周</button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="icon-btn"
            aria-label="上一周期"
            onClick={() => setDay(day - (view === 'week' ? 7 : view === '3day' ? 3 : 1) * 86400_000)}
          >
            <ChevronLeft size={16} />
          </button>
          <button className="btn ghost sm" onClick={() => setDay(startOfDay(Date.now()).getTime())}>今天</button>
          <button
            className="icon-btn"
            aria-label="下一周期"
            onClick={() => setDay(day + (view === 'week' ? 7 : view === '3day' ? 3 : 1) * 86400_000)}
          >
            <ChevronRight size={16} />
          </button>
          <span className="toolbar-date-label">
            {format(day, 'M月d日 EEEE', { locale: zhCN })}
          </span>
        </div>

        <div className="toolbar-spacer" />

        {view === 'day' && (
          <>
            <button
              className={`chip ${showActual ? 'active' : ''}`}
              title="在时间轴右侧叠加显示当天实际时间记录"
              onClick={() => setShowActual((v) => !v)}
            >
              {showActual ? <Eye size={12} /> : <EyeOff size={12} />}实际对比
            </button>
            <button
              className={`chip ${showTray ? 'active' : ''}`}
              onClick={() => setShowTray((v) => !v)}
            >
              {showTray ? <PanelRightClose size={12} /> : <PanelRightOpen size={12} />}待排程
            </button>
          </>
        )}

        <button className="btn ghost sm" title="导入 .ics 日历" onClick={() => fileRef.current?.click()}>
          <Upload size={13} />导入
        </button>
        <button className="btn ghost sm" title="导出 .ics 日历" onClick={exportCurrent}>
          <Download size={13} />导出
        </button>
        <button className="btn sm" onClick={() => setEditing(emptyEvent(day))}>
          <Plus size={14} />新建日程
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".ics,text/calendar"
          hidden
          onChange={(e) => { void handleIcsFile(e.target.files?.[0]); e.target.value = '' }}
        />
      </div>

      {view === 'day' ? (
        <div className={`schedule-layout ${showTray ? '' : 'no-tray'}`}>
          <div className="card timeline-card">
            <div className="timeline-scroll" ref={scrollRef}>
              <div className="tl-body">
                <div className="tl-gutter">
                  {HOURS.map((h) => {
                    const nearNow = isViewingToday && Math.abs(nowTop - (h * ROW_HEIGHT + 10)) < 18
                    return (
                      <div className="tl-hour" key={h} style={nearNow ? { opacity: 0 } : undefined}>
                        {String(h).padStart(2, '0')}:00
                      </div>
                    )
                  })}
                  {isViewingToday && (
                    <div className="tl-now-badge" style={{ top: nowTop }}>
                      {fmtTime(now)}
                    </div>
                  )}
                </div>

                <div
                  ref={trackRef}
                  className="tl-track"
                  style={{ height: TIMELINE_HEIGHT }}
                  onPointerDown={createAt}
                  onPointerMove={(e) => {
                    if ((e.target as HTMLElement).closest('.ev-block') || drag || trayDrag?.active) {
                      setHoverMin(null)
                      return
                    }
                    const rect = e.currentTarget.getBoundingClientRect()
                    setHoverMin(
                      calcCenteredSlotStartMin(
                        e.clientY - rect.top,
                        PX_PER_MIN,
                        DEFAULT_CREATE_MIN,
                        CREATE_SNAP_MIN,
                      ),
                    )
                  }}
                  onPointerLeave={() => setHoverMin(null)}
                >
                  {HOURS.map((h) => <div className="tl-slot" key={h} />)}

                  {/* 空白槽位悬停预判 */}
                  {hoverMin !== null && !drag && !trayDrag?.active && (
                    <div
                      className="tl-hover-ghost"
                      style={{ top: hoverMin * PX_PER_MIN, height: DEFAULT_CREATE_MIN * PX_PER_MIN }}
                    >
                      {fmtTime(dayStart + hoverMin * 60_000)} – {fmtTime(dayStart + (hoverMin + DEFAULT_CREATE_MIN) * 60_000)} · 点击创建
                    </div>
                  )}

                  {/* 拖拽待办落位预览 */}
                  {trayDrag?.active && trayDrag.dropStartMin !== null && (
                    <div
                      className={`tl-drop-ghost ${trayDrag.hasConflict ? 'conflict' : ''}`}
                      style={{
                        top: trayDrag.dropStartMin * PX_PER_MIN,
                        height: Math.max(MIN_BLOCK_HEIGHT, trayDrag.durMin * PX_PER_MIN),
                      }}
                    >
                      <span className="truncate" style={{ fontWeight: 600 }}>{trayDrag.task.title}</span>
                      <span className="tabular" style={{ fontSize: 11, opacity: 0.9 }}>
                        {fmtTime(dayStart + trayDrag.dropStartMin * 60_000)} – {fmtTime(Math.min(dayEnd, dayStart + (trayDrag.dropStartMin + trayDrag.durMin) * 60_000))}
                        {trayDrag.hasConflict ? ' · 与已有日程重叠' : ' · 松开排入'}
                      </span>
                    </div>
                  )}

                  {/* 当前时间红线 */}
                  {isViewingToday && (
                    <div className="tl-now-line" style={{ top: nowTop }} />
                  )}

                  {/* 实际记录绿色窄条对比层 */}
                  {showActual && dayEntries.map((entry) => {
                    const top = Math.max(0, ((entry.startAt - dayStart) / 60_000) * PX_PER_MIN)
                    const height = Math.max(6, (entry.durationSec / 60) * PX_PER_MIN)
                    return (
                      <div
                        key={`act-${entry.id}`}
                        className="tl-actual-block"
                        style={{ top, height }}
                        title={`实际记录：${CATEGORY_LABEL[entry.category]} · ${fmtTime(entry.startAt)}–${fmtTime(entry.endAt)} (${fmtDurationShort(entry.durationSec)})${entry.note ? ` · ${entry.note}` : ''}`}
                      />
                    )
                  })}

                  {visibleEvents.map(({ event: ev, lane, laneCount }) => {
                    const meta = TYPE_META[ev.type]
                    const linkedTask = ev.taskId !== undefined ? tasks.find((t) => t.id === ev.taskId) : undefined
                    const linkedDone = linkedTask?.status === 'done'
                    const active = drag?.id === ev.id
                    const shift = active && drag ? drag.deltaMin * 60_000 : 0
                    const isResize = active && drag?.mode === 'resize'
                    const shownStart = isResize ? ev.startAt : ev.startAt + shift
                    const shownEnd = isResize ? Math.max(ev.startAt + 15 * 60_000, ev.endAt + shift) : ev.endAt + shift
                    const clampedStart = Math.max(dayStart, shownStart)
                    const clampedEnd = Math.min(dayEnd, shownEnd)
                    const top = Math.max(0, ((clampedStart - dayStart) / 60_000) * PX_PER_MIN)
                    const height = Math.max(MIN_BLOCK_HEIGHT, ((clampedEnd - clampedStart) / 60_000) * PX_PER_MIN)
                    const rightReserve = showActual ? 18 : 6
                    return (
                      <div
                        key={ev.id}
                        className={`ev-block ${active ? 'dragging' : ''} ${isResize ? 'resizing' : ''} ${linkedDone ? 'task-done' : ''}`}
                        style={{
                          top,
                          height,
                          left: `calc(4px + (100% - ${rightReserve + 4}px) * ${lane} / ${laneCount})`,
                          width: `calc((100% - ${rightReserve + 4}px) / ${laneCount} - 4px)`,
                          background: meta.bg,
                          '--ev-accent': meta.color,
                        } as CSSProperties}
                        onPointerDown={(e) => beginDrag(e, ev)}
                      >
                        <div className="ev-title">{ev.title}</div>
                        {height >= 42 && (
                          <div className="ev-time">
                            {fmtTime(shownStart)} – {fmtTime(shownEnd)} · {linkedDone ? '已完成' : meta.label}
                          </div>
                        )}
                        <div className="ev-actions">
                          {linkedTask && !linkedDone && (
                            <button
                              className="icon-btn sm"
                              title="标记关联待办已完成"
                              onClick={() => {
                                void completeTask(linkedTask.id!).then(() =>
                                  showToast(`已完成「${linkedTask.title}」`, { variant: 'success' }),
                                )
                              }}
                            >
                              <Check size={12} />
                            </button>
                          )}
                          <button className="icon-btn sm" title="按此时长开始专注" onClick={() => void beginFocus(ev)}>
                            <Play size={12} />
                          </button>
                          <button className="icon-btn sm" title="编辑" onClick={() => setEditing({ ...ev })}>
                            <Pencil size={12} />
                          </button>
                          <button className="icon-btn sm danger" title="删除" onClick={() => void handleDeleteEvent(ev)}>
                            <Trash2 size={12} />
                          </button>
                        </div>
                        <div className="ev-resize-handle" onPointerDown={(e) => beginDrag(e, ev, true)} />
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>

          {showTray && (
            <div className="card schedule-side schedule-inspector">
              <div className="inspector-section schedule-summary-section">
                <div className="schedule-summary-head">
                  <div>
                    <div className="card-title">今日日程概览</div>
                    <div className="card-sub">
                      {dayEvents.length} 项 · 空闲 {Math.max(0, Number(((9 * 60 - totalPlannedMin) / 60).toFixed(1)))}h
                    </div>
                  </div>
                  <SplitDuration sec={totalPlannedMin * 60} size={26} />
                </div>
                <div className="schedule-dist-bar" aria-hidden="true">
                  {typeBreakdown.length > 0 ? (
                    typeBreakdown.map((item) => (
                      <span
                        key={item.type}
                        style={{ width: `${item.pct}%`, background: TYPE_META[item.type].color }}
                      />
                    ))
                  ) : (
                    <span style={{ width: '100%', background: 'var(--surface-3)' }} />
                  )}
                </div>
                <div className="schedule-dist-legend">
                  {(['task', 'meeting', 'personal', 'break'] as EventType[]).map((type) => {
                    const entry = typeBreakdown.find((i) => i.type === type)
                    const mins = entry ? Math.round(entry.min) : 0
                    return (
                      <span key={type} className={mins === 0 ? 'muted' : ''}>
                        <i style={{ background: TYPE_META[type].color }} />
                        <span>{TYPE_META[type].label}</span>
                        <b className="tabular">{mins >= 60 ? `${(mins / 60).toFixed(1)}h` : `${mins}m`}</b>
                      </span>
                    )
                  })}
                </div>
              </div>

              <div className="inspector-section schedule-tray-section">
                <div>
                  <div className="card-title" style={{ justifyContent: 'space-between' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <CalendarPlus size={14} style={{ color: 'var(--accent)' }} />
                      待排程任务
                    </span>
                    <span className="badge tabular">{unscheduledTasks.length}</span>
                  </div>
                  <div className="card-sub">拖到时间轴精确落位，点击选时段，或点 + 自动填空</div>
                </div>
                <div className="tray-task-list">
                  {unscheduledTasks.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: 'var(--text-faint)', padding: '20px 0', textAlign: 'center' }}>
                      所有待办任务均有近期排程
                    </div>
                  ) : (
                    unscheduledTasks.map(({ task: t, hadPastEvent }) => {
                      const p = t.projectId !== undefined ? projects.find((x) => x.id === t.projectId) : undefined
                      const isDraggingThis = trayDrag?.active && trayDrag.task.id === t.id
                      const durMin = clampTaskDurationMin(t.estimatedMin, 60)
                      return (
                        <div
                          key={t.id}
                          role="button"
                          tabIndex={0}
                          className={`tray-task-item ${isDraggingThis ? 'dragging' : ''}`}
                          onPointerDown={(e) => beginTrayDrag(e, t)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setSchedulingTask(t)
                            }
                          }}
                        >
                          <GripVertical size={13} className="tray-task-grip" aria-hidden="true" />
                          <div className="tray-task-copy">
                            <span className="truncate" style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-strong)' }}>
                              {t.title}
                            </span>
                            <span className="tray-task-meta tabular">
                              {t.priority === 'high' && <span className="tray-prio-tag">高优</span>}
                              {p && (
                                <span className="tray-task-proj truncate">
                                  <span className="proj-dot" style={{ background: p.color, width: 5, height: 5 }} />
                                  {p.name}
                                </span>
                              )}
                              <span>{durMin}m</span>
                              {hadPastEvent && <span className="tray-task-requeue">待重排</span>}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn sm tray-task-quick"
                            title="一键填入最近空闲时段"
                            aria-label={`一键安排「${t.title}」到空闲时段`}
                            onClick={(e) => {
                              e.stopPropagation()
                              void quickScheduleTask(t)
                            }}
                          >
                            <Plus size={13} />
                          </button>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>

              <div className="inspector-section schedule-free-section">
                <div className="card-title">今日空闲时段</div>
                {freeSlots.length === 0 ? (
                  <div className="card-sub">09:00–21:00 已排满</div>
                ) : (
                  <div className="free-slots-list">
                    {freeSlots.map((slot) => (
                      <button
                        key={slot.start}
                        className="free-slot-chip tabular"
                        onClick={() => {
                          const next = emptyEvent(day)
                          next.startAt = slot.start
                          next.endAt = Math.min(slot.end, slot.start + 3600_000)
                          setEditing(next)
                        }}
                      >
                        <span>{fmtTime(slot.start)} – {fmtTime(slot.end)}</span>
                        <span className="free-slot-dur">
                          {slot.durMin >= 60 ? `${Number((slot.durMin / 60).toFixed(1))}h` : `${slot.durMin}m`}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          className="multi-day-grid"
          style={{ gridTemplateColumns: `repeat(${multiDays.length}, minmax(0, 1fr))` }}
        >
          {multiDays.map((d) => {
            const ds = startOfDay(d).getTime()
            const evs = events.filter((e) => e.startAt >= ds && e.startAt < ds + 86400_000).sort((a, b) => a.startAt - b.startAt)
            const isToday = ds === startOfDay(now).getTime()
            return (
              <div className={`card day-col ${isToday ? 'today' : ''}`} key={ds}>
                <div className="day-col-head">{format(d, 'EEE M/d', { locale: zhCN })}</div>
                {evs.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-faint)', textAlign: 'center', marginTop: 28 }}>空闲</div>
                ) : (
                  evs.map((ev) => (
                    <div
                      key={ev.id}
                      className="week-ev-pill"
                      style={{ background: TYPE_META[ev.type].bg, '--ev-accent': TYPE_META[ev.type].color } as CSSProperties}
                      onClick={() => setEditing({ ...ev })}
                    >
                      <div className="truncate" style={{ fontWeight: 600 }}>{ev.title}</div>
                      <div className="tabular" style={{ fontSize: 11, color: 'var(--text-sub)', marginTop: 2 }}>
                        {fmtTime(ev.startAt)}–{fmtTime(ev.endAt)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )
          })}
        </div>
      )}

      {editing && (
        <Modal
          title={editing.id ? '编辑日程' : '新建日程'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setEditing(null)}>取消</button>
              <button className="btn" onClick={() => void save()}>保存</button>
            </>
          }
        >
          <div className="field">
            <label>标题 *</label>
            <input
              className="input"
              autoFocus
              value={editing.title}
              placeholder="例如：深度开发、产品评审会"
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            />
          </div>
          <div className="field-row">
            <div className="field">
              <label>类型</label>
              <select
                className="select"
                value={editing.type}
                onChange={(e) => setEditing({ ...editing, type: e.target.value as EventType })}
              >
                {(Object.keys(TYPE_META) as EventType[]).map((k) => (
                  <option key={k} value={k}>{TYPE_META[k].label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>所属项目</label>
              <select
                className="select"
                value={editing.projectId ?? ''}
                onChange={(e) => setEditing({ ...editing, projectId: e.target.value ? Number(e.target.value) : undefined })}
              >
                <option value="">未分类</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>开始时间</label>
              <input
                className="input"
                type="datetime-local"
                value={format(editing.startAt, "yyyy-MM-dd'T'HH:mm")}
                onChange={(e) => {
                  const v = new Date(e.target.value).getTime()
                  if (!isNaN(v)) setEditing({ ...editing, startAt: v, endAt: Math.max(v + 1800_000, editing.endAt) })
                }}
              />
            </div>
            <div className="field">
              <label>结束时间</label>
              <input
                className="input"
                type="datetime-local"
                value={format(editing.endAt, "yyyy-MM-dd'T'HH:mm")}
                onChange={(e) => {
                  const v = new Date(e.target.value).getTime()
                  if (!isNaN(v)) setEditing({ ...editing, endAt: v })
                }}
              />
            </div>
          </div>
          <div className="field">
            <label>关联任务（可选）</label>
            <select
              className="select"
              value={editing.taskId ?? ''}
              onChange={(e) => {
                const nextTaskId = e.target.value ? Number(e.target.value) : undefined
                if (nextTaskId === undefined) {
                  setEditing({ ...editing, taskId: undefined })
                  return
                }
                const prevLinked = editing.taskId !== undefined
                  ? tasks.find((t) => t.id === editing.taskId)
                  : undefined
                const linked = tasks.find((t) => t.id === nextTaskId)
                if (!linked) {
                  setEditing({ ...editing, taskId: nextTaskId })
                  return
                }
                const shouldReplaceTitle = !editing.title.trim() || (prevLinked && editing.title.trim() === prevLinked.title)
                const nextEnd = linked.estimatedMin && linked.estimatedMin > 0
                  ? editing.startAt + clampTaskDurationMin(linked.estimatedMin) * 60_000
                  : editing.endAt
                setEditing({
                  ...editing,
                  taskId: nextTaskId,
                  type: 'task',
                  title: shouldReplaceTitle ? linked.title : editing.title,
                  projectId: linked.projectId ?? editing.projectId,
                  endAt: nextEnd,
                })
              }}
            >
              <option value="">不关联</option>
              {tasks.filter((t) => t.status !== 'done').map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>备注</label>
            <textarea
              className="textarea"
              value={editing.note ?? ''}
              onChange={(e) => setEditing({ ...editing, note: e.target.value })}
            />
          </div>
        </Modal>
      )}

      {importPreview && (
        <Modal
          title="确认导入日程"
          onClose={() => setImportPreview(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setImportPreview(null)}>取消</button>
              <button
                className="btn"
                onClick={async () => {
                  await addEvents(importPreview)
                  showToast(`已导入 ${importPreview.length} 条日程${importSkipped ? ` · 跳过 ${importSkipped} 条重复` : ''}`, { variant: 'success' })
                  setImportPreview(null)
                }}
              >
                <Check size={14} />导入 {importPreview.length} 条
              </button>
            </>
          }
        >
          <p style={{ fontSize: 13, color: 'var(--text-sub)' }}>
            识别到 <strong>{importPreview.length}</strong> 条新日程
            {importSkipped > 0 ? `，另有 ${importSkipped} 条重复将被跳过。` : '。'}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {importPreview.slice(0, 8).map((ev, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                <span className="proj-dot" style={{ background: TYPE_META[ev.type].color }} />
                <span className="truncate" style={{ flex: 1 }}>{ev.title}</span>
                <span className="tabular" style={{ color: 'var(--text-faint)' }}>
                  {format(ev.startAt, 'M/d HH:mm')}–{format(ev.endAt, 'HH:mm')}
                </span>
              </div>
            ))}
            {importPreview.length > 8 && (
              <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>还有 {importPreview.length - 8} 条…</span>
            )}
          </div>
        </Modal>
      )}

      {schedulingTask && (
        <TaskScheduleModal
          task={schedulingTask}
          initialDay={day}
          onClose={() => setSchedulingTask(null)}
          onSaved={(savedDay) => setDay(savedDay)}
        />
      )}

      {trayDrag?.active && (
        <div
          className="tray-drag-pill"
          style={{ left: trayDrag.clientX + 12, top: trayDrag.clientY - 14 }}
        >
          <span className="truncate" style={{ maxWidth: 180 }}>{trayDrag.task.title}</span>
          <span className="tabular" style={{ opacity: 0.72 }}>{trayDrag.durMin}m</span>
        </div>
      )}
    </div>
  )
}
