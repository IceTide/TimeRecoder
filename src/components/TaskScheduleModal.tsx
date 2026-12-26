import { useMemo, useState } from 'react'
import { addDays, format, isSameDay, startOfDay } from 'date-fns'
import { AlertTriangle, Calendar, Clock, Trash2 } from 'lucide-react'
import Modal from './Modal'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import {
  clampTaskDurationMin,
  combineLocalDateAndTime,
  findConflictingEvents,
  findFreeSlotCandidates,
  findRecommendedSlot,
  formatTimeInput,
  hasExplicitTime,
  parseLocalDateInput,
} from '../domain/taskScheduling'
import { fmtTime, PRIORITY_LABEL } from '../domain/time'
import type { CalendarEvent, Task } from '../types'

interface Props {
  task: Task
  initialDay?: number
  existingEvent?: CalendarEvent | null
  onClose: () => void
  onSaved?: (savedDayStart: number) => void
}

const DURATION_PRESETS = [25, 45, 60, 90]

export default function TaskScheduleModal({
  task,
  initialDay,
  existingEvent,
  onClose,
  onSaved,
}: Props) {
  const events = useStore((s) => s.events)
  const projects = useStore((s) => s.projects)
  const defaultMin = useStore((s) => s.settings.focusPresets[0] || 60)
  const addEvent = useStore((s) => s.addEvent)
  const updateEvent = useStore((s) => s.updateEvent)
  const deleteEvent = useStore((s) => s.deleteEvent)
  const restoreEvent = useStore((s) => s.restoreEvent)
  const navigate = useUIStore((s) => s.navigate)

  const todayStart = useMemo(() => startOfDay(Date.now()).getTime(), [])
  const tomorrowStart = useMemo(() => addDays(todayStart, 1).getTime(), [todayStart])
  const afterTomorrowStart = useMemo(() => addDays(todayStart, 2).getTime(), [todayStart])

  const [mode, setMode] = useState<'reschedule' | 'add'>(existingEvent ? 'reschedule' : 'add')

  const initialDuration = useMemo(() => {
    if (existingEvent && existingEvent.endAt > existingEvent.startAt) {
      return clampTaskDurationMin(Math.round((existingEvent.endAt - existingEvent.startAt) / 60_000), defaultMin)
    }
    return clampTaskDurationMin(task.estimatedMin, 60)
  }, [existingEvent, task.estimatedMin, defaultMin])

  const initialSlot = useMemo(() => {
    if (existingEvent) {
      return { startAt: existingEvent.startAt, endAt: existingEvent.endAt }
    }
    const baseDay = initialDay !== undefined
      ? startOfDay(initialDay).getTime()
      : task.dueDate && task.dueDate >= todayStart
        ? startOfDay(task.dueDate).getTime()
        : todayStart
    const preferred = initialDay === undefined && hasExplicitTime(task.dueDate) && task.dueDate! >= todayStart
      ? task.dueDate
      : undefined
    return findRecommendedSlot(events, baseDay, initialDuration, { preferredStartAt: preferred })
  }, [existingEvent, initialDay, task.dueDate, todayStart, events, initialDuration])

  const [dateStr, setDateStr] = useState(() => format(initialSlot.startAt, 'yyyy-MM-dd'))
  const [timeStr, setTimeStr] = useState(() => formatTimeInput(initialSlot.startAt))
  const [durationMin, setDurationMin] = useState<number>(initialDuration)

  const project = task.projectId !== undefined ? projects.find((p) => p.id === task.projectId) : undefined
  const excludeId = mode === 'reschedule' ? existingEvent?.id : undefined

  const selectedDayStart = useMemo(() => {
    const parsed = parseLocalDateInput(dateStr)
    return parsed ?? todayStart
  }, [dateStr, todayStart])

  const startAt = useMemo(() => {
    return combineLocalDateAndTime(dateStr, timeStr) ?? selectedDayStart + 9 * 3600_000
  }, [dateStr, timeStr, selectedDayStart])

  const safeDurMin = clampTaskDurationMin(durationMin, 60)
  const endAt = startAt + safeDurMin * 60_000

  const conflicts = useMemo(
    () => findConflictingEvents(events, startAt, endAt, excludeId),
    [events, startAt, endAt, excludeId],
  )

  const candidates = useMemo(
    () => findFreeSlotCandidates(events, selectedDayStart, safeDurMin, { excludeEventId: excludeId, maxCount: 4 }),
    [events, selectedDayStart, safeDurMin, excludeId],
  )

  const dueDayStart = task.dueDate && task.dueDate >= todayStart ? startOfDay(task.dueDate).getTime() : null
  const showDueDayChip =
    dueDayStart !== null &&
    !isSameDay(dueDayStart, todayStart) &&
    !isSameDay(dueDayStart, tomorrowStart) &&
    !isSameDay(dueDayStart, afterTomorrowStart)

  const selectDay = (targetDay: number) => {
    setDateStr(format(targetDay, 'yyyy-MM-dd'))
    const preferred = dueDayStart !== null && isSameDay(targetDay, dueDayStart) && hasExplicitTime(task.dueDate)
      ? task.dueDate
      : undefined
    const rec = findRecommendedSlot(events, targetDay, safeDurMin, {
      preferredStartAt: preferred,
      excludeEventId: excludeId,
    })
    setTimeStr(formatTimeInput(rec.startAt))
  }

  const jumpToNextFree = () => {
    const rec = findRecommendedSlot(events, selectedDayStart, safeDurMin, { excludeEventId: excludeId })
    setTimeStr(formatTimeInput(rec.startAt))
    if (rec.hasConflict) {
      showToast('当天暂未找到完全空闲的时段，可尝试切换日期或缩短时长', { variant: 'warning' })
    }
  }

  const handleSave = async () => {
    const targetDay = startOfDay(startAt).getTime()
    if (mode === 'reschedule' && existingEvent?.id) {
      await updateEvent(existingEvent.id, {
        title: task.title,
        projectId: task.projectId,
        startAt,
        endAt,
      })
      showToast(`已调整「${task.title}」至 ${format(startAt, 'M/d HH:mm')}`, {
        variant: 'success',
        action: { label: '去日程', onClick: () => navigate({ type: 'schedule', day: targetDay }) },
      })
    } else {
      await addEvent({
        title: task.title,
        type: 'task',
        taskId: task.id,
        projectId: task.projectId,
        startAt,
        endAt,
      })
      showToast(`已安排「${task.title}」到 ${format(startAt, 'M/d HH:mm')}`, {
        variant: 'success',
        action: { label: '去日程', onClick: () => navigate({ type: 'schedule', day: targetDay }) },
      })
    }
    onSaved?.(targetDay)
    onClose()
  }

  const handleRemoveExisting = async () => {
    if (!existingEvent?.id) return
    const snap = await deleteEvent(existingEvent.id)
    showToast(`已取消「${task.title}」的日程排期`, {
      action: snap ? { label: '撤销', onClick: () => restoreEvent(snap) } : undefined,
    })
    onClose()
  }

  return (
    <Modal
      title={existingEvent && mode === 'reschedule' ? '调整日程安排' : '安排到日程'}
      onClose={onClose}
      footer={
        <div className="task-sched-foot">
          <div>
            {existingEvent?.id && mode === 'reschedule' && (
              <button type="button" className="btn ghost sm danger" onClick={() => void handleRemoveExisting()}>
                <Trash2 size={13} />取消该日程
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn ghost" onClick={onClose}>取消</button>
            <button type="button" className="btn primary" onClick={() => void handleSave()}>
              {existingEvent && mode === 'reschedule' ? '更新日程' : '确认安排'}
            </button>
          </div>
        </div>
      }
    >
      <div className="task-sched-head">
        <div className="task-sched-title truncate">{task.title}</div>
        <div className="task-sched-badges">
          <span className={`prio-label prio-${task.priority}`}>
            <span className="prio-dot" />{PRIORITY_LABEL[task.priority]}
          </span>
          {project && (
            <span className="meta-inline proj">
              <span className="proj-dot" style={{ background: project.color, width: 6, height: 6 }} />
              {project.name}
            </span>
          )}
          {task.estimatedMin && (
            <span className="meta-inline tabular">预计 {task.estimatedMin}m</span>
          )}
        </div>
      </div>

      {existingEvent && (
        <div className="task-sched-mode">
          <div className="segmented compact">
            <button
              type="button"
              className={mode === 'reschedule' ? 'active' : ''}
              onClick={() => {
                setMode('reschedule')
                setDateStr(format(existingEvent.startAt, 'yyyy-MM-dd'))
                setTimeStr(formatTimeInput(existingEvent.startAt))
              }}
            >
              调整已有排程
            </button>
            <button
              type="button"
              className={mode === 'add' ? 'active' : ''}
              onClick={() => {
                setMode('add')
                const rec = findRecommendedSlot(events, selectedDayStart, safeDurMin)
                setTimeStr(formatTimeInput(rec.startAt))
              }}
            >
              另增一条时段
            </button>
          </div>
          <span className="task-sched-existing tabular">
            当前：{format(existingEvent.startAt, 'M/d HH:mm')}–{fmtTime(existingEvent.endAt)}
          </span>
        </div>
      )}

      <div className="field">
        <label>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Calendar size={12} />排程日期
          </span>
        </label>
        <div className="task-sched-day-row">
          <div className="task-sched-pills">
            <button
              type="button"
              className={`chip ${isSameDay(selectedDayStart, todayStart) ? 'active' : ''}`}
              onClick={() => selectDay(todayStart)}
            >
              今天
            </button>
            <button
              type="button"
              className={`chip ${isSameDay(selectedDayStart, tomorrowStart) ? 'active' : ''}`}
              onClick={() => selectDay(tomorrowStart)}
            >
              明天
            </button>
            <button
              type="button"
              className={`chip ${isSameDay(selectedDayStart, afterTomorrowStart) ? 'active' : ''}`}
              onClick={() => selectDay(afterTomorrowStart)}
            >
              后天
            </button>
            {showDueDayChip && dueDayStart !== null && (
              <button
                type="button"
                className={`chip ${isSameDay(selectedDayStart, dueDayStart) ? 'active' : ''}`}
                onClick={() => selectDay(dueDayStart)}
              >
                截止日 {format(dueDayStart, 'M/d')}
              </button>
            )}
          </div>
          <input
            className="input sm"
            style={{ width: 138 }}
            type="date"
            value={dateStr}
            onChange={(e) => {
              const parsed = parseLocalDateInput(e.target.value)
              if (parsed !== undefined) selectDay(parsed)
            }}
          />
        </div>
      </div>

      <div className="field">
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Clock size={12} />开始时刻与时长
          </span>
          <span className="tabular" style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 500 }}>
            {fmtTime(startAt)} – {fmtTime(endAt)}
          </span>
        </label>
        <div className="task-sched-time-row">
          <input
            className="input sm"
            style={{ width: 112 }}
            type="time"
            step={300}
            value={timeStr}
            onChange={(e) => setTimeStr(e.target.value)}
          />
          <div className="task-sched-pills">
            {DURATION_PRESETS.map((m) => (
              <button
                key={m}
                type="button"
                className={`chip tabular ${safeDurMin === m ? 'active' : ''}`}
                onClick={() => setDurationMin(m)}
              >
                {m}m
              </button>
            ))}
          </div>
          <input
            className="input sm tabular"
            style={{ width: 64, textAlign: 'center' }}
            type="number"
            min={15}
            max={240}
            step={5}
            value={durationMin}
            aria-label="自定义时长（分钟）"
            onChange={(e) => setDurationMin(Number(e.target.value) || 15)}
          />
        </div>
      </div>

      {candidates.length > 0 && (
        <div className="field">
          <label>推荐空闲时段</label>
          <div className="task-sched-pills">
            {candidates.map((c) => {
              const label = formatTimeInput(c.startAt)
              const active = c.startAt === startAt
              return (
                <button
                  key={c.startAt}
                  type="button"
                  className={`chip tabular ${active ? 'active' : ''}`}
                  onClick={() => setTimeStr(label)}
                >
                  {label}–{fmtTime(c.endAt)}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="task-sched-conflict">
          <AlertTriangle size={14} />
          <div className="task-sched-conflict-copy">
            <span>
              与「{conflicts[0].title}」（{fmtTime(conflicts[0].startAt)}–{fmtTime(conflicts[0].endAt)}）
              {conflicts.length > 1 ? `等 ${conflicts.length} 项日程` : ''}时间重叠
            </span>
          </div>
          <button type="button" className="btn ghost sm" onClick={jumpToNextFree}>
            改到空闲时段
          </button>
        </div>
      )}
    </Modal>
  )
}
