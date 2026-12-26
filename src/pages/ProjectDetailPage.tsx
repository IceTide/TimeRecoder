import { useEffect, useMemo, useRef, useState } from 'react'
import { format, isToday } from 'date-fns'
import { Calendar, CalendarPlus, Check, FileBarChart2, FolderKanban, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import TaskEditorDrawer, { createEmptyTask } from '../components/TaskEditorDrawer'
import TaskScheduleModal from '../components/TaskScheduleModal'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { filterEntriesInRange, getRangeBounds, sumDurationSec } from '../domain/analytics'
import { formatParallelTasksJoined, getLinkedTaskIds, recordIncludesTask } from '../domain/focusTasks'
import { parseTaskInput, RECURRENCE_LABEL } from '../domain/taskInput'
import { getTaskScheduleInfo, hasExplicitTime, type TaskScheduleInfo } from '../domain/taskScheduling'
import { useTodayStart } from '../hooks/useTodayStart'
import { CATEGORY_LABEL, PRIORITY_LABEL, fmtCurrency, fmtDate, fmtDurationShort, fmtTime } from '../domain/time'
import type { CalendarEvent, Priority, Task } from '../types'

interface Props {
  projectId: number
}

const NEXT_PRIORITY: Record<Priority, Priority> = {
  low: 'medium',
  medium: 'high',
  high: 'low',
}

export default function ProjectDetailPage({ projectId }: Props) {
  const projects = useStore((s) => s.projects)
  const tasks = useStore((s) => s.tasks)
  const entries = useStore((s) => s.entries)
  const events = useStore((s) => s.events)
  const focus = useStore((s) => s.focus)
  const currencySymbol = useStore((s) => s.settings.currencySymbol)
  const defaultMin = useStore((s) => s.settings.focusPresets[0] || 25)
  const addTask = useStore((s) => s.addTask)
  const completeTask = useStore((s) => s.completeTask)
  const updateTask = useStore((s) => s.updateTask)
  const deleteTask = useStore((s) => s.deleteTask)
  const restoreTask = useStore((s) => s.restoreTask)
  const deleteProject = useStore((s) => s.deleteProject)
  const restoreProject = useStore((s) => s.restoreProject)
  const startFocus = useStore((s) => s.startFocus)
  const toggleFocusTask = useStore((s) => s.toggleFocusTask)

  const navigate = useUIStore((s) => s.navigate)
  const setAnalyticsTab = useUIStore((s) => s.setAnalyticsTab)
  const openProjectModal = useUIStore((s) => s.openProjectModal)
  const todayStart = useTodayStart()

  const [quickTitle, setQuickTitle] = useState('')
  const [editingTask, setEditingTask] = useState<Task | null>(null)
  const [scheduling, setScheduling] = useState<{ task: Task; existingEvent: CalendarEvent | null } | null>(null)
  const [inlineEditId, setInlineEditId] = useState<number | null>(null)
  const [inlineTitle, setInlineTitle] = useState('')
  const titleClickTimerRef = useRef<number | null>(null)
  const inlineCommittedRef = useRef(false)

  useEffect(() => {
    setEditingTask(null)
    setScheduling(null)
    setInlineEditId(null)
    setInlineTitle('')
    setQuickTitle('')
    if (titleClickTimerRef.current !== null) {
      window.clearTimeout(titleClickTimerRef.current)
      titleClickTimerRef.current = null
    }
  }, [projectId])

  useEffect(() => {
    return () => {
      if (titleClickTimerRef.current !== null) {
        window.clearTimeout(titleClickTimerRef.current)
      }
    }
  }, [])

  const project = projects.find((p) => p.id === projectId)
  const projTasks = useMemo(() => {
    const rank: Record<Priority, number> = { high: 0, medium: 1, low: 2 }
    return tasks
      .filter((t) => t.projectId === projectId)
      .sort((a, b) => {
        if (a.status === 'done' && b.status !== 'done') return 1
        if (b.status === 'done' && a.status !== 'done') return -1
        if (a.status === 'doing' && b.status !== 'doing') return -1
        if (b.status === 'doing' && a.status !== 'doing') return 1
        return rank[a.priority] - rank[b.priority] || (a.dueDate ?? Infinity) - (b.dueDate ?? Infinity) || b.createdAt - a.createdAt
      })
  }, [tasks, projectId])

  const projTaskIdSet = useMemo(
    () => new Set(projTasks.map((t) => t.id).filter((id): id is number => id !== undefined)),
    [projTasks],
  )
  const projEntries = useMemo(
    () =>
      entries
        .filter((e) => e.projectId === projectId || getLinkedTaskIds(e).some((id) => projTaskIdSet.has(id)))
        .sort((a, b) => b.startAt - a.startAt),
    [entries, projectId, projTaskIdSet],
  )
  const taskScheduleMap = useMemo(() => {
    const now = Date.now()
    const map = new Map<number, TaskScheduleInfo>()
    for (const t of projTasks) {
      if (typeof t.id === 'number') {
        map.set(t.id, getTaskScheduleInfo(t.id, events, now))
      }
    }
    return map
  }, [projTasks, events])

  const activeFocusTaskIds = useMemo(() => new Set(getLinkedTaskIds(focus)), [focus])

  const weekBounds = useMemo(() => getRangeBounds('week', todayStart), [todayStart])
  const totalSec = useMemo(() => sumDurationSec(projEntries), [projEntries])
  const weekSec = useMemo(() => sumDurationSec(filterEntriesInRange(projEntries, weekBounds.from, weekBounds.to)), [projEntries, weekBounds])
  const doneCount = projTasks.filter((t) => t.status === 'done').length
  const billable = project?.hourlyRate ? (totalSec / 3600) * project.hourlyRate : null

  if (!project) {
    return (
      <div className="page-container">
        <div className="card card-pad">
          <EmptyState
            icon={FolderKanban}
            title="未找到该项目"
            hint="该项目可能已被删除"
            actionLabel="返回专注工作台"
            onAction={() => navigate({ type: 'focus' })}
          />
        </div>
      </div>
    )
  }

  const taskTimeSec = (id?: number) =>
    id === undefined ? 0 : entries.filter((e) => recordIncludesTask(e, id)).reduce((s, e) => s + e.durationSec, 0)

  const handleQuickAdd = async () => {
    const raw = quickTitle.trim()
    if (!raw) return
    const parsed = parseTaskInput(raw)
    await addTask({
      title: parsed.title || raw,
      projectId,
      priority: parsed.priority ?? 'medium',
      status: 'todo',
      estimatedMin: parsed.estimatedMin,
      dueDate: parsed.dueDate,
      tags: parsed.tags,
      subtasks: [],
      recurrence: parsed.recurrence ?? 'none',
      createdAt: Date.now(),
    })
    setQuickTitle('')
    showToast(`已添加到「${project.name}」`, { variant: 'success' })
  }

  const startInlineRename = (t: Task) => {
    if (t.id === undefined) return
    inlineCommittedRef.current = false
    setInlineEditId(t.id)
    setInlineTitle(t.title)
  }

  const cancelInlineRename = () => {
    inlineCommittedRef.current = true
    setInlineEditId(null)
  }

  const commitInlineRename = async (t: Task) => {
    if (inlineCommittedRef.current) return
    inlineCommittedRef.current = true
    if (t.id === undefined) {
      setInlineEditId(null)
      return
    }
    const next = inlineTitle.trim()
    setInlineEditId(null)
    if (!next || next === t.title) return
    await updateTask(t.id, { title: next })
    showToast('任务标题已更新', { variant: 'success' })
  }

  const handleDeleteTask = async (t: Task) => {
    if (t.id === undefined) return
    const snapshot = await deleteTask(t.id)
    if (editingTask?.id === t.id) setEditingTask(null)
    showToast(`已删除「${t.title}」`, {
      action: snapshot ? { label: '撤销', onClick: () => restoreTask(snapshot) } : undefined,
    })
  }

  const toggleSubtask = async (t: Task, subId: string) => {
    if (t.id === undefined || !t.subtasks) return
    await updateTask(t.id, {
      subtasks: t.subtasks.map((s) => (s.id === subId ? { ...s, done: !s.done } : s)),
    })
  }

  const openSchedule = (t: Task) => {
    const info = t.id !== undefined ? taskScheduleMap.get(t.id) : undefined
    setScheduling({ task: t, existingEvent: info?.nextEvent ?? null })
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ width: 14, height: 14, borderRadius: '50%', background: project.color, flexShrink: 0 }} />
          <div>
            <h1 className="page-title">{project.name}</h1>
            <p className="page-desc">
              {project.description || '项目专属工作区：聚焦任务、工时与客户交付报告'}
            </p>
          </div>
        </div>
        <div className="page-actions">
          <button className="btn ghost sm" onClick={() => setAnalyticsTab('client', projectId)}>
            <FileBarChart2 size={14} />生成客户报告
          </button>
          <button className="btn ghost sm" onClick={() => openProjectModal(projectId)}>
            <Pencil size={14} />编辑
          </button>
          <button
            className="btn danger sm"
            onClick={async () => {
              const snapshot = await deleteProject(projectId)
              navigate({ type: 'focus' })
              showToast(`已删除项目「${project.name}」`, {
                action: snapshot ? { label: '撤销', onClick: () => restoreProject(snapshot) } : undefined,
              })
            }}
          >
            <Trash2 size={14} />删除
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="card kpi-card"><span className="kpi-label">累计投入</span><span className="kpi-value accent">{fmtDurationShort(totalSec)}</span><span className="kpi-sub">{projEntries.length} 条记录</span></div>
        <div className="card kpi-card"><span className="kpi-label">本周投入</span><span className="kpi-value">{fmtDurationShort(weekSec)}</span><span className="kpi-sub">本周累计</span></div>
        <div className="card kpi-card"><span className="kpi-label">任务进度</span><span className="kpi-value">{doneCount} / {projTasks.length}</span><span className="kpi-sub">已完成任务</span></div>
        <div className="card kpi-card">
          <span className="kpi-label">{billable !== null ? '预计费用' : '小时费率'}</span>
          <span className="kpi-value">{billable !== null ? fmtCurrency(billable, currencySymbol) : '未设置'}</span>
          <span className="kpi-sub">{project.hourlyRate ? `${fmtCurrency(project.hourlyRate, currencySymbol)} / 小时` : '编辑项目可配置费率'}</span>
        </div>
      </div>

      <div className="charts-grid">
        <div className="card card-pad">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
              <div className="card-title">项目任务</div>
              <span style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>点击编辑 · 双击改名</span>
            </div>
            <button
              className="btn ghost sm"
              onClick={() => setEditingTask(createEmptyTask(projectId))}
            >
              <Plus size={13} />详细新建
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <input
              className="input sm"
              placeholder={`添加任务到「${project.name}」（支持 !高 45m 明天 #标签）…`}
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleQuickAdd() }}
            />
            <button className="btn sm" onClick={() => void handleQuickAdd()}>
              <Plus size={14} />添加
            </button>
          </div>

          {projTasks.length === 0 ? (
            <EmptyState icon={FolderKanban} title="暂无项目任务" hint="在上方输入任务名称即可快速归入此项目" />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {projTasks.map((t) => {
                const isInlineEditing = inlineEditId === t.id
                const spent = taskTimeSec(t.id)
                const nextEv = t.status !== 'done' && t.id !== undefined ? taskScheduleMap.get(t.id)?.nextEvent ?? null : null
                const dueHasTime = hasExplicitTime(t.dueDate)
                const overdue = Boolean(t.dueDate && t.status !== 'done' && (dueHasTime ? t.dueDate < Date.now() : t.dueDate < todayStart))
                const dueToday = Boolean(t.dueDate && isToday(t.dueDate))
                const doneSubs = t.subtasks?.filter((s) => s.done).length ?? 0

                return (
                  <div className={`todo-row compact proj-task-row ${t.status === 'done' ? 'done' : ''}`} key={t.id}>
                    <button
                      className={`todo-check ${t.status === 'done' ? 'done' : ''}`}
                      aria-label={t.status === 'done' ? '标记为未完成' : '标记完成'}
                      onClick={() => (t.status === 'done' ? void updateTask(t.id!, { status: 'todo', completedAt: undefined }) : void completeTask(t.id!))}
                    >
                      {t.status === 'done' && <Check size={11} strokeWidth={2.5} />}
                    </button>

                    <div
                      className="todo-main"
                      onClick={() => {
                        if (!isInlineEditing) setEditingTask(t)
                      }}
                    >
                      {isInlineEditing ? (
                        <input
                          className="input sm proj-inline-title-input"
                          autoFocus
                          value={inlineTitle}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setInlineTitle(e.target.value)}
                          onBlur={() => void commitInlineRename(t)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void commitInlineRename(t)
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelInlineRename()
                            }
                          }}
                        />
                      ) : (
                        <div
                          className="todo-title"
                          title="单击编辑详情，双击快速修改标题"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (titleClickTimerRef.current !== null) {
                              window.clearTimeout(titleClickTimerRef.current)
                            }
                            titleClickTimerRef.current = window.setTimeout(() => {
                              titleClickTimerRef.current = null
                              setEditingTask(t)
                            }, 220)
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation()
                            if (titleClickTimerRef.current !== null) {
                              window.clearTimeout(titleClickTimerRef.current)
                              titleClickTimerRef.current = null
                            }
                            startInlineRename(t)
                          }}
                        >
                          {t.title}
                        </div>
                      )}

                      <div className="todo-meta">
                        <button
                          type="button"
                          className={`badge prio-${t.priority} proj-prio-btn`}
                          title="点击切换优先级"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (t.id !== undefined) {
                              void updateTask(t.id, { priority: NEXT_PRIORITY[t.priority] })
                            }
                          }}
                        >
                          {PRIORITY_LABEL[t.priority]}
                        </button>
                        {t.status === 'doing' && <span className="badge accent">进行中</span>}
                        {(t.estimatedMin || spent > 0) && (
                          <span className="badge tabular">
                            {t.estimatedMin
                              ? (spent > 0 ? `${Math.round(spent / 60)}/${t.estimatedMin}m` : `${t.estimatedMin}m`)
                              : fmtDurationShort(spent)}
                          </span>
                        )}
                        {t.dueDate && (
                          <span className={`meta-inline tabular ${overdue ? 'overdue' : dueToday ? 'today' : ''}`}>
                            {overdue ? '已逾期 · ' : dueToday ? '今日 ' : ''}
                            {fmtDate(t.dueDate, dueHasTime ? 'M/d HH:mm' : 'M/d')}
                          </span>
                        )}
                        {nextEv && (
                          <button
                            type="button"
                            className="meta-inline scheduled tabular"
                            title="已安排到日程（点击调整时段）"
                            onClick={(e) => {
                              e.stopPropagation()
                              openSchedule(t)
                            }}
                          >
                            <Calendar size={11} />
                            已排 {isToday(nextEv.startAt) ? fmtTime(nextEv.startAt) : format(nextEv.startAt, 'M/d HH:mm')}
                          </button>
                        )}
                        {t.recurrence && t.recurrence !== 'none' && (
                          <span className="meta-inline muted">{RECURRENCE_LABEL[t.recurrence]}</span>
                        )}
                        {(t.tags ?? []).map((tag) => <span className="meta-tag" key={tag}>#{tag}</span>)}
                      </div>

                      {!!t.subtasks?.length && (
                        <div className="subtask-inline" onClick={(e) => e.stopPropagation()}>
                          {t.subtasks.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              className={`subtask-chip ${s.done ? 'done' : ''}`}
                              onClick={() => void toggleSubtask(t, s.id)}
                            >
                              <span className={`subtask-box ${s.done ? 'done' : ''}`}>
                                {s.done && <Check size={9} strokeWidth={3} />}
                              </span>
                              <span>{s.title}</span>
                            </button>
                          ))}
                          <span className="tabular meta-count">{doneSubs}/{t.subtasks.length}</span>
                        </div>
                      )}
                    </div>

                    <div className="todo-actions proj-task-actions">
                      {t.status !== 'done' && (
                        <>
                          <button
                            className={`icon-btn sm ${t.id !== undefined && activeFocusTaskIds.has(t.id) ? 'scheduled-active' : ''}`}
                            title={focus ? (t.id !== undefined && activeFocusTaskIds.has(t.id) ? '正在本轮专注中' : '加入本轮并行专注') : '开始专注'}
                            onClick={async () => {
                              if (focus) {
                                if (t.id !== undefined && !activeFocusTaskIds.has(t.id)) {
                                  toggleFocusTask(t.id)
                                  if (t.status === 'todo') await updateTask(t.id, { status: 'doing' })
                                  showToast(`已将「${t.title}」加入本轮并行专注`, { variant: 'success' })
                                } else {
                                  navigate({ type: 'focus' })
                                }
                                return
                              }
                              await startFocus({ mode: 'countdown', plannedMin: t.estimatedMin || defaultMin, taskId: t.id })
                              if (t.id !== undefined && t.status === 'todo') await updateTask(t.id, { status: 'doing' })
                              navigate({ type: 'focus' })
                            }}
                          >
                            {focus && (t.id === undefined || !activeFocusTaskIds.has(t.id)) ? <Plus size={13} /> : <Play size={13} />}
                          </button>
                          <button
                            className={`icon-btn sm ${nextEv ? 'scheduled-active' : ''}`}
                            title={nextEv ? `已排程于 ${format(nextEv.startAt, 'M/d HH:mm')}，点击调整` : '安排到日程'}
                            onClick={() => openSchedule(t)}
                          >
                            <CalendarPlus size={13} />
                          </button>
                        </>
                      )}
                      <button
                        className="icon-btn sm"
                        title="编辑任务详情"
                        aria-label={`编辑任务：${t.title}`}
                        onClick={() => setEditingTask(t)}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        className="icon-btn sm danger"
                        title="删除任务"
                        aria-label={`删除任务：${t.title}`}
                        onClick={() => void handleDeleteTask(t)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="card card-pad">
          <div className="card-title" style={{ marginBottom: 12 }}>最近时间记录</div>
          {projEntries.length === 0 ? (
            <EmptyState icon={FileBarChart2} title="暂无时间记录" hint="关联该项目进行专注后，记录会自动汇总到这里" />
          ) : (
            projEntries.slice(0, 12).map((e) => {
              const linkedTitle = formatParallelTasksJoined(tasks, getLinkedTaskIds(e))
              return (
                <div className="entry-row" key={e.id} style={{ paddingInline: 4 }}>
                  <div className="entry-bar" style={{ background: `var(--cat-${e.category})` }} />
                  <div className="entry-main">
                    <div className="entry-title truncate">{linkedTitle || e.note || CATEGORY_LABEL[e.category]}</div>
                    <div className="entry-sub">{fmtDate(e.startAt, 'M/d')} {fmtTime(e.startAt)}–{fmtTime(e.endAt)} · {CATEGORY_LABEL[e.category]}</div>
                  </div>
                  <div className="entry-dur">{fmtDurationShort(e.durationSec)}</div>
                </div>
              )
            })
          )}
        </div>
      </div>

      <TaskEditorDrawer
        task={editingTask}
        onClose={() => setEditingTask(null)}
        onOpenSchedule={(t, existingEvent) => setScheduling({ task: t, existingEvent })}
      />

      {scheduling && (
        <TaskScheduleModal
          task={scheduling.task}
          existingEvent={scheduling.existingEvent}
          onClose={() => setScheduling(null)}
        />
      )}
    </div>
  )
}
