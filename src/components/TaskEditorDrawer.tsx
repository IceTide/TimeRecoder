import { useEffect, useMemo, useState } from 'react'
import { format, isToday, startOfDay } from 'date-fns'
import { Calendar, CalendarPlus, Check, Trash2, X } from 'lucide-react'
import Drawer from './Drawer'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { newSubtaskId, RECURRENCE_LABEL } from '../domain/taskInput'
import {
  combineLocalDateAndTime,
  formatTimeInput,
  getTaskScheduleInfo,
  hasExplicitTime,
  parseLocalDateInput,
} from '../domain/taskScheduling'
import { getLinkedTaskIds, recordIncludesTask } from '../domain/focusTasks'
import { CATEGORY_LABEL, fmtDate, fmtDurationShort, fmtTime } from '../domain/time'
import type { CalendarEvent, Priority, Recurrence, Subtask, Task, TaskStatus } from '../types'

interface Props {
  task: Task | null
  onClose: () => void
  onOpenSchedule?: (task: Task, existingEvent: CalendarEvent | null) => void
}

export function createEmptyTask(projectId?: number): Task {
  return {
    title: '',
    projectId,
    priority: 'medium',
    status: 'todo',
    tags: [],
    subtasks: [],
    recurrence: 'none',
    createdAt: Date.now(),
  }
}

export default function TaskEditorDrawer({ task, onClose, onOpenSchedule }: Props) {
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const entries = useStore((s) => s.entries)
  const events = useStore((s) => s.events)
  const addTask = useStore((s) => s.addTask)
  const updateTask = useStore((s) => s.updateTask)
  const completeTask = useStore((s) => s.completeTask)
  const deleteTask = useStore((s) => s.deleteTask)
  const restoreTask = useStore((s) => s.restoreTask)
  const navigate = useUIStore((s) => s.navigate)

  const [editing, setEditing] = useState<Task | null>(null)
  const [newSubText, setNewSubText] = useState('')
  const [newTagText, setNewTagText] = useState('')

  useEffect(() => {
    if (!task) {
      setEditing(null)
      return
    }
    setEditing({
      ...task,
      tags: [...(task.tags ?? [])],
      subtasks: (task.subtasks ?? []).map((s) => ({ ...s })),
    })
    setNewSubText('')
    setNewTagText('')
  }, [task])

  const editHistory = useMemo(
    () =>
      editing?.id
        ? entries.filter((e) => recordIncludesTask(e, editing.id!)).sort((a, b) => b.startAt - a.startAt)
        : [],
    [editing?.id, entries],
  )

  const nextEv = useMemo(() => {
    if (!editing?.id || editing.status === 'done') return null
    return getTaskScheduleInfo(editing.id, events, Date.now()).nextEvent
  }, [editing?.id, editing?.status, events])

  if (!editing) return null

  const handleDelete = async () => {
    if (!editing.id) return
    const snapshot = await deleteTask(editing.id)
    onClose()
    showToast(`已删除「${editing.title}」`, {
      action: snapshot ? { label: '撤销', onClick: () => restoreTask(snapshot) } : undefined,
    })
  }

  const saveEditing = async (openSchedulerAfter = false) => {
    if (!editing.title.trim()) {
      showToast('请填写任务标题', { variant: 'warning' })
      return
    }
    const clean: Task = {
      ...editing,
      title: editing.title.trim(),
      subtasks: (editing.subtasks ?? []).filter((s) => s.title.trim()),
      completedAt: editing.status === 'done' ? editing.completedAt : undefined,
    }
    let savedTask: Task
    if (editing.id) {
      const prev = tasks.find((t) => t.id === editing.id)
      if (clean.status === 'done' && prev?.status !== 'done') {
        await updateTask(editing.id, { ...clean, status: prev?.status ?? 'todo' })
        await completeTask(editing.id)
      } else {
        await updateTask(editing.id, clean)
      }
      savedTask = clean
      showToast('任务已更新', { variant: 'success' })
    } else {
      const createdAt = Date.now()
      const newId = await addTask({ ...clean, createdAt })
      savedTask = { ...clean, id: newId, createdAt }
      showToast('任务已创建', { variant: 'success' })
    }
    onClose()
    if (openSchedulerAfter && savedTask.status !== 'done' && onOpenSchedule) {
      const info = savedTask.id !== undefined ? getTaskScheduleInfo(savedTask.id, events, Date.now()) : undefined
      onOpenSchedule(savedTask, info?.nextEvent ?? null)
    }
  }

  return (
    <Drawer
      title={editing.id ? '任务详情' : '新建任务'}
      onClose={onClose}
      footer={
        <>
          <div>
            {editing.id && (
              <button className="btn danger" onClick={() => void handleDelete()}>
                <Trash2 size={13} />删除
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn ghost" onClick={onClose}>取消</button>
            {!editing.id && editing.status !== 'done' && onOpenSchedule && (
              <button className="btn ghost" onClick={() => void saveEditing(true)}>
                <CalendarPlus size={13} />保存并排期
              </button>
            )}
            <button className="btn" onClick={() => void saveEditing(false)}>保存</button>
          </div>
        </>
      }
    >
      <div className="field">
        <label>任务标题 *</label>
        <input
          className="input"
          autoFocus
          value={editing.title}
          placeholder="输入任务标题"
          onChange={(e) => setEditing({ ...editing, title: e.target.value })}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void saveEditing() }}
        />
      </div>

      <div className="field-row">
        <div className="field">
          <label>项目</label>
          <select
            className="select"
            value={editing.projectId ?? ''}
            onChange={(e) => setEditing({ ...editing, projectId: e.target.value ? Number(e.target.value) : undefined })}
          >
            <option value="">未分类</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label>优先级</label>
          <select
            className="select"
            value={editing.priority}
            onChange={(e) => setEditing({ ...editing, priority: e.target.value as Priority })}
          >
            <option value="high">高</option>
            <option value="medium">中</option>
            <option value="low">低</option>
          </select>
        </div>
      </div>

      <div className="field-row-3">
        <div className="field">
          <label>状态</label>
          <select
            className="select"
            value={editing.status}
            onChange={(e) => setEditing({ ...editing, status: e.target.value as TaskStatus })}
          >
            <option value="todo">待办</option>
            <option value="doing">进行中</option>
            <option value="done">已完成</option>
          </select>
        </div>
        <div className="field">
          <label>预计(分)</label>
          <input
            className="input"
            type="number"
            min="0"
            value={editing.estimatedMin ?? ''}
            onChange={(e) => setEditing({ ...editing, estimatedMin: e.target.value ? Number(e.target.value) : undefined })}
          />
        </div>
        <div className="field">
          <label>重复</label>
          <select
            className="select"
            value={editing.recurrence ?? 'none'}
            onChange={(e) => setEditing({ ...editing, recurrence: e.target.value as Recurrence })}
          >
            {(Object.keys(RECURRENCE_LABEL) as Recurrence[]).map((r) => (
              <option key={r} value={r}>{RECURRENCE_LABEL[r]}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <label>截止日期与时刻（可选）</label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="input"
            type="date"
            value={editing.dueDate ? fmtDate(editing.dueDate) : ''}
            onChange={(e) => setEditing({ ...editing, dueDate: parseLocalDateInput(e.target.value, editing.dueDate) })}
          />
          <input
            className="input"
            style={{ width: 126, flexShrink: 0 }}
            type="time"
            disabled={!editing.dueDate}
            value={editing.dueDate && hasExplicitTime(editing.dueDate) ? formatTimeInput(editing.dueDate) : ''}
            onChange={(e) => {
              if (!editing.dueDate) return
              const dayStr = fmtDate(editing.dueDate)
              if (!e.target.value) {
                setEditing({ ...editing, dueDate: parseLocalDateInput(dayStr) })
              } else {
                const combined = combineLocalDateAndTime(dayStr, e.target.value)
                if (combined !== undefined) setEditing({ ...editing, dueDate: combined })
              }
            }}
          />
          {editing.dueDate && (
            <button
              type="button"
              className="icon-btn sm"
              title="清除截止日期"
              onClick={() => setEditing({ ...editing, dueDate: undefined })}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {editing.id && editing.status !== 'done' && onOpenSchedule && (
        <div className="field">
          <label>日程排期</label>
          <div className="drawer-schedule-box">
            {nextEv ? (
              <>
                <div className="drawer-schedule-info tabular">
                  <Calendar size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span>
                    {isToday(nextEv.startAt) ? '今日' : format(nextEv.startAt, 'M/d')}{' '}
                    {fmtTime(nextEv.startAt)} – {fmtTime(nextEv.endAt)}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      const target = editing
                      onClose()
                      onOpenSchedule(target, nextEv)
                    }}
                  >
                    调整
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      onClose()
                      navigate({ type: 'schedule', day: startOfDay(nextEv.startAt).getTime() })
                    }}
                  >
                    去日程
                  </button>
                </div>
              </>
            ) : (
              <>
                <span style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>尚未安排到时间轴</span>
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    const target = editing
                    onClose()
                    onOpenSchedule(target, null)
                  }}
                >
                  <CalendarPlus size={13} />安排到日程
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <div className="field">
        <label>标签</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {(editing.tags ?? []).map((tag) => (
            <button
              key={tag}
              className="chip active"
              onClick={() => setEditing({ ...editing, tags: editing.tags.filter((x) => x !== tag) })}
            >
              #{tag} ×
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="input sm"
            placeholder="新标签，回车添加"
            value={newTagText}
            onChange={(e) => setNewTagText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                const tag = newTagText.trim().replace(/^#/, '')
                if (tag && !editing.tags.includes(tag)) {
                  setEditing({ ...editing, tags: [...editing.tags, tag] })
                }
                setNewTagText('')
              }
            }}
          />
        </div>
      </div>

      <div className="field">
        <label>子任务（{editing.subtasks?.filter((s) => s.done).length ?? 0}/{editing.subtasks?.length ?? 0}）</label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {(editing.subtasks ?? []).map((s: Subtask) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                className={`subtask-box ${s.done ? 'done' : ''}`}
                onClick={() =>
                  setEditing({
                    ...editing,
                    subtasks: (editing.subtasks ?? []).map((x) => (x.id === s.id ? { ...x, done: !x.done } : x)),
                  })
                }
              >
                {s.done && <Check size={9} strokeWidth={3} />}
              </button>
              <input
                className="input sm"
                value={s.title}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    subtasks: (editing.subtasks ?? []).map((x) => (x.id === s.id ? { ...x, title: e.target.value } : x)),
                  })
                }
              />
              <button
                className="icon-btn sm"
                onClick={() => setEditing({ ...editing, subtasks: (editing.subtasks ?? []).filter((x) => x.id !== s.id) })}
              >
                <X size={13} />
              </button>
            </div>
          ))}
          <input
            className="input sm"
            placeholder="输入子任务，回车快速添加…"
            value={newSubText}
            onChange={(e) => setNewSubText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && newSubText.trim()) {
                e.preventDefault()
                setEditing({
                  ...editing,
                  subtasks: [...(editing.subtasks ?? []), { id: newSubtaskId(), title: newSubText.trim(), done: false }],
                })
                setNewSubText('')
              }
            }}
          />
        </div>
      </div>

      <div className="field">
        <label>备注</label>
        <textarea
          className="textarea"
          value={editing.note ?? ''}
          placeholder="补充背景、验收标准或链接…"
          onChange={(e) => setEditing({ ...editing, note: e.target.value })}
        />
      </div>

      {editHistory.length > 0 && (
        <div className="field">
          <label>历史投入记录（共 {fmtDurationShort(editHistory.reduce((s, e) => s + e.durationSec, 0))}）</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {editHistory.slice(0, 6).map((e) => {
              const parallelCount = getLinkedTaskIds(e).length
              return (
                <div
                  key={e.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 12,
                    color: 'var(--text-sub)',
                    padding: '6px 10px',
                    borderRadius: 6,
                    background: 'var(--surface-2)',
                  }}
                >
                  <span>
                    {fmtDate(e.startAt, 'M/d HH:mm')} · {CATEGORY_LABEL[e.category]}
                    {parallelCount > 1 ? ` · 并行 ${parallelCount} 项` : ''}
                  </span>
                  <span className="tabular">{fmtDurationShort(e.durationSec)}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </Drawer>
  )
}
