import { useMemo, useState } from 'react'
import { format, isToday, startOfDay } from 'date-fns'
import {
  ArrowLeft, ArrowRight, Calendar, CalendarPlus, Check, Columns3, List,
  ListTodo, Play, Plus, Search, Trash2, X,
} from 'lucide-react'
import EmptyState from '../components/EmptyState'
import TaskEditorDrawer, { createEmptyTask } from '../components/TaskEditorDrawer'
import TaskScheduleModal from '../components/TaskScheduleModal'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import {
  extractPreviewTokens, matchProjectByName, parseTaskInput, RECURRENCE_LABEL,
} from '../domain/taskInput'
import {
  clampTaskDurationMin,
  findConflictingEvents,
  findRecommendedSlot,
  getTaskScheduleInfo,
  hasExplicitTime,
  type TaskScheduleInfo,
} from '../domain/taskScheduling'
import { getLinkedTaskIds, recordIncludesTask } from '../domain/focusTasks'
import { PRIORITY_LABEL, fmtDate, fmtDurationShort, fmtTime } from '../domain/time'
import type { CalendarEvent, Task, TaskStatus } from '../types'

type FilterKey = 'all' | 'today' | TaskStatus
type SortKey = 'priority' | 'due' | 'newest' | 'estimate'

const emptyTask = (): Task => createEmptyTask()

export default function TodoPage() {
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const entries = useStore((s) => s.entries)
  const events = useStore((s) => s.events)
  const focus = useStore((s) => s.focus)
  const defaultMin = useStore((s) => s.settings.focusPresets[0] || 25)
  const addTask = useStore((s) => s.addTask)
  const updateTask = useStore((s) => s.updateTask)
  const completeTask = useStore((s) => s.completeTask)
  const deleteTask = useStore((s) => s.deleteTask)
  const restoreTask = useStore((s) => s.restoreTask)
  const addEvent = useStore((s) => s.addEvent)
  const startFocus = useStore((s) => s.startFocus)
  const toggleFocusTask = useStore((s) => s.toggleFocusTask)
  const navigate = useUIStore((s) => s.navigate)

  const [viewMode, setViewMode] = useState<'list' | 'kanban'>('list')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [projectFilter, setProjectFilter] = useState<number | 'all' | 'none'>('all')
  const [tagFilter, setTagFilter] = useState('')
  const [sortBy, setSortBy] = useState<SortKey>('priority')
  const [query, setQuery] = useState('')
  const [quick, setQuick] = useState('')
  const [quickSyncOverride, setQuickSyncOverride] = useState<boolean | null>(null)
  const [editing, setEditing] = useState<Task | null>(null)
  const [scheduling, setScheduling] = useState<{ task: Task; existingEvent: CalendarEvent | null } | null>(null)

  const allTags = useMemo(
    () => Array.from(new Set(tasks.flatMap((t) => t.tags ?? []))).sort(),
    [tasks],
  )
  const parsedQuick = useMemo(() => parseTaskInput(quick), [quick])
  const previewTokens = useMemo(() => extractPreviewTokens(quick, projects), [quick, projects])
  const quickHasTime = hasExplicitTime(parsedQuick.dueDate)
  const quickHasDate = Boolean(parsedQuick.dueDate)
  const willSyncQuickToSchedule = quickSyncOverride ?? quickHasTime
  const todayStart = startOfDay(Date.now()).getTime()

  const taskScheduleMap = useMemo(() => {
    const now = Date.now()
    const map = new Map<number, TaskScheduleInfo>()
    for (const t of tasks) {
      if (typeof t.id === 'number') {
        map.set(t.id, getTaskScheduleInfo(t.id, events, now))
      }
    }
    return map
  }, [tasks, events])

  const filtered = useMemo(() => {
    const rank = { high: 0, medium: 1, low: 2 }
    return tasks
      .filter((t) => {
        if (viewMode === 'kanban') return true
        if (filter === 'all') return true
        if (filter === 'today') return t.status !== 'done' && !!t.dueDate && isToday(t.dueDate)
        return t.status === filter
      })
      .filter((t) => projectFilter === 'all' || (projectFilter === 'none' ? !t.projectId : t.projectId === projectFilter))
      .filter((t) => !tagFilter || (t.tags ?? []).includes(tagFilter))
      .filter((t) => !query.trim() || t.title.toLowerCase().includes(query.trim().toLowerCase()))
      .sort((a, b) => {
        if (a.status === 'done' && b.status !== 'done') return 1
        if (b.status === 'done' && a.status !== 'done') return -1
        if (sortBy === 'due') return (a.dueDate ?? Infinity) - (b.dueDate ?? Infinity)
        if (sortBy === 'newest') return b.createdAt - a.createdAt
        if (sortBy === 'estimate') return (b.estimatedMin ?? 0) - (a.estimatedMin ?? 0)
        return rank[a.priority] - rank[b.priority] || b.createdAt - a.createdAt
      })
  }, [tasks, viewMode, filter, projectFilter, tagFilter, query, sortBy])

  const taskTimeSec = (id?: number) =>
    id === undefined ? 0 : entries.filter((e) => recordIncludesTask(e, id)).reduce((s, e) => s + e.durationSec, 0)

  const activeFocusTaskIds = useMemo(() => new Set(getLinkedTaskIds(focus)), [focus])

  const quickAdd = async () => {
    if (!quick.trim()) return
    const parsed = parseTaskInput(quick)
    const proj = matchProjectByName(projects, parsed.projectName)
    const taskId = await addTask({
      title: parsed.title,
      projectId: proj?.id,
      priority: parsed.priority ?? 'medium',
      status: 'todo',
      estimatedMin: parsed.estimatedMin,
      dueDate: parsed.dueDate,
      tags: parsed.tags,
      recurrence: parsed.recurrence ?? 'none',
      subtasks: [],
      createdAt: Date.now(),
    })

    const shouldSchedule = quickSyncOverride ?? hasExplicitTime(parsed.dueDate)
    setQuick('')
    setQuickSyncOverride(null)

    if (shouldSchedule) {
      const durMin = clampTaskDurationMin(parsed.estimatedMin, 60)
      const explicitTime = hasExplicitTime(parsed.dueDate)
      let startAt: number
      let endAt: number
      let conflictNote = ''
      if (explicitTime && parsed.dueDate !== undefined) {
        startAt = parsed.dueDate
        endAt = startAt + durMin * 60_000
        if (findConflictingEvents(events, startAt, endAt).length > 0) {
          conflictNote = '（与已有日程重叠）'
        }
      } else {
        const targetDay = parsed.dueDate !== undefined ? startOfDay(parsed.dueDate).getTime() : todayStart
        const rec = findRecommendedSlot(events, targetDay, durMin)
        startAt = rec.startAt
        endAt = rec.endAt
        if (rec.hasConflict) conflictNote = '（时段较满，可微调）'
      }
      await addEvent({
        title: parsed.title,
        type: 'task',
        taskId,
        projectId: proj?.id,
        startAt,
        endAt,
      })
      const targetDayStart = startOfDay(startAt).getTime()
      showToast(`已添加「${parsed.title}」并排入 ${format(startAt, 'M/d HH:mm')}${conflictNote}`, {
        variant: 'success',
        action: { label: '去日程', onClick: () => navigate({ type: 'schedule', day: targetDayStart }) },
      })
      return
    }

    showToast(`已添加「${parsed.title}」`, { variant: 'success' })
  }

  const toggleDone = async (t: Task) => {
    if (!t.id) return
    if (t.status === 'done') await updateTask(t.id, { status: 'todo', completedAt: undefined })
    else {
      await completeTask(t.id)
      showToast(`已完成「${t.title}」`, { variant: 'success' })
    }
  }

  const toggleSubtask = async (t: Task, subId: string) => {
    if (!t.id || !t.subtasks) return
    await updateTask(t.id, {
      subtasks: t.subtasks.map((s) => (s.id === subId ? { ...s, done: !s.done } : s)),
    })
  }

  const handleDelete = async (t: Task) => {
    if (!t.id) return
    const snapshot = await deleteTask(t.id)
    if (editing?.id === t.id) setEditing(null)
    showToast(`已删除「${t.title}」`, {
      action: snapshot ? { label: '撤销', onClick: () => restoreTask(snapshot) } : undefined,
    })
  }

  const beginFocus = async (t: Task) => {
    if (focus) {
      if (t.id !== undefined && !activeFocusTaskIds.has(t.id)) {
        toggleFocusTask(t.id)
        if (t.status === 'todo') await updateTask(t.id, { status: 'doing' })
        showToast(`已将「${t.title}」加入本轮并行专注`, {
          variant: 'success',
          action: { label: '去专注页', onClick: () => navigate({ type: 'focus' }) },
        })
        return
      }
      navigate({ type: 'focus' })
      showToast('该任务已在本轮专注中', { variant: 'info' })
      return
    }
    await startFocus({ mode: 'countdown', plannedMin: t.estimatedMin || defaultMin, taskId: t.id })
    if (t.id && t.status === 'todo') await updateTask(t.id, { status: 'doing' })
    navigate({ type: 'focus' })
    showToast(`已开始专注「${t.title}」`, { variant: 'success' })
  }

  const openScheduleModal = (t: Task) => {
    const info = t.id !== undefined ? taskScheduleMap.get(t.id) : undefined
    setScheduling({ task: t, existingEvent: info?.nextEvent ?? null })
  }

  const openEditor = (t: Task) => {
    setEditing({ ...t, subtasks: [...(t.subtasks ?? [])], tags: [...(t.tags ?? [])] })
  }

  return (
    <div className="page-container">
      {/* 单行统一工具栏（置于顶部，为 Windows 窗口控制按钮预留安全区） */}
      <div className="toolbar">
        {viewMode === 'list' && (
          <div className="segmented" role="tablist" aria-label="任务筛选">
            {([['all', '全部'], ['today', '今日到期'], ['todo', '待办'], ['doing', '进行中'], ['done', '已完成']] as [FilterKey, string][]).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={filter === k}
                className={filter === k ? 'active' : ''}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="toolbar-spacer" />

        <select
          className="select sm"
          style={{ width: 112 }}
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value === 'all' ? 'all' : e.target.value === 'none' ? 'none' : Number(e.target.value))}
        >
          <option value="all">全部项目</option>
          <option value="none">未分类</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>

        {allTags.length > 0 && (
          <select
            className="select sm"
            style={{ width: 104 }}
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          >
            <option value="">全部标签</option>
            {allTags.map((tag) => <option key={tag} value={tag}>#{tag}</option>)}
          </select>
        )}

        <select className="select sm" style={{ width: 104 }} value={sortBy} onChange={(e) => setSortBy(e.target.value as SortKey)}>
          <option value="priority">按优先级</option>
          <option value="due">按截止日期</option>
          <option value="newest">按最新创建</option>
          <option value="estimate">按预计时长</option>
        </select>

        <div style={{ position: 'relative', width: 152 }}>
          <Search
            size={13}
            style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-faint)', pointerEvents: 'none' }}
          />
          <input
            className="input sm"
            style={{ paddingLeft: 28, paddingRight: query ? 26 : 9 }}
            placeholder="搜索任务…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              className="icon-btn sm"
              style={{ position: 'absolute', right: 3, top: '50%', transform: 'translateY(-50%)' }}
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="segmented compact">
          <button className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} title="列表视图">
            <List size={13} />
          </button>
          <button className={viewMode === 'kanban' ? 'active' : ''} onClick={() => setViewMode('kanban')} title="看板视图">
            <Columns3 size={13} />
          </button>
        </div>

        <button className="btn sm" onClick={() => openEditor(emptyTask())}>
          <Plus size={14} />新建任务
        </button>
      </div>

      {/* 自然语言 Quick-Add + 实时预览芯片 */}
      <div className="card quick-add-card">
        <div className="quick-add-row">
          <Plus size={15} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
          <input
            className="quick-add-input"
            placeholder="快速添加：明天 15:00 完成评审 !高 @产品研发 #核心 预计60分 每周"
            value={quick}
            onChange={(e) => {
              const v = e.target.value
              setQuick(v)
              if (!v.trim()) setQuickSyncOverride(null)
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') void quickAdd() }}
          />
          <button className="btn sm" disabled={!quick.trim()} onClick={() => void quickAdd()}>
            添加
          </button>
        </div>
        {(previewTokens.length > 0 || quick.trim().length > 0) && (
          <div className="preview-tokens">
            {previewTokens.map((tok, i) => (
              <span key={i} className="badge preview-chip">{tok.label}</span>
            ))}
            {(quickHasDate || quickHasTime || quickSyncOverride !== null) && (
              <button
                type="button"
                className={`badge preview-chip actionable ${willSyncQuickToSchedule ? 'active' : ''}`}
                title={willSyncQuickToSchedule ? '创建任务时自动加入日程时间轴（点击关闭）' : '点击以在创建任务时顺便安排进日程'}
                onClick={() => setQuickSyncOverride(!willSyncQuickToSchedule)}
              >
                <Calendar size={11} />
                {willSyncQuickToSchedule ? '同时加入日程' : '+ 加入日程'}
              </button>
            )}
          </div>
        )}
      </div>

      {viewMode === 'list' ? (
        <div className="card todo-list">
          {filtered.length === 0 ? (
            <EmptyState
              icon={ListTodo}
              title={query ? '没有匹配的任务' : '还没有任务'}
              hint="在上方用一句话快速添加，或点击「新建任务」开始规划"
              actionLabel="新建任务"
              onAction={() => openEditor(emptyTask())}
            />
          ) : (
            filtered.map((t) => {
              const proj = t.projectId !== undefined ? projects.find((p) => p.id === t.projectId) : undefined
              const spent = taskTimeSec(t.id)
              const overdue = t.status !== 'done' && !!t.dueDate && t.dueDate < todayStart
              const dueToday = t.status !== 'done' && !!t.dueDate && isToday(t.dueDate)
              const doneSubs = t.subtasks?.filter((s) => s.done).length ?? 0
              const sched = t.id !== undefined ? taskScheduleMap.get(t.id) : undefined
              const nextEv = t.status !== 'done' ? sched?.nextEvent ?? null : null
              const dueHasTime = hasExplicitTime(t.dueDate)

              return (
                <div className={`todo-row prio-edge-${t.priority} ${t.status === 'done' ? 'done' : ''}`} key={t.id}>
                  <button
                    className={`todo-check ${t.status === 'done' ? 'done' : ''}`}
                    aria-label={t.status === 'done' ? '标记未完成' : '标记完成'}
                    onClick={() => void toggleDone(t)}
                  >
                    {t.status === 'done' && <Check size={12} strokeWidth={2.5} />}
                  </button>

                  <div className="todo-main" onClick={() => openEditor(t)}>
                    <div className="todo-title">{t.title}</div>
                    <div className="todo-meta">
                      <span className={`prio-label prio-${t.priority}`}>
                        <span className="prio-dot" />{PRIORITY_LABEL[t.priority]}
                      </span>
                      {proj && (
                        <span className="meta-inline proj">
                          <span className="proj-dot" style={{ background: proj.color, width: 6, height: 6 }} />
                          {proj.name}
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
                            openScheduleModal(t)
                          }}
                        >
                          <Calendar size={11} />
                          已排 {isToday(nextEv.startAt) ? fmtTime(nextEv.startAt) : format(nextEv.startAt, 'M/d HH:mm')}
                        </button>
                      )}
                      {t.recurrence && t.recurrence !== 'none' && (
                        <span className="meta-inline muted">{RECURRENCE_LABEL[t.recurrence]}</span>
                      )}
                      {t.tags.map((tag) => <span className="meta-tag" key={tag}>#{tag}</span>)}
                    </div>

                    {!!t.subtasks?.length && (
                      <div className="subtask-inline" onClick={(e) => e.stopPropagation()}>
                        {t.subtasks.map((s) => (
                          <button
                            key={s.id}
                            className={`subtask-chip ${s.done ? 'done' : ''}`}
                            onClick={() => void toggleSubtask(t, s.id)}
                          >
                            <span className={`subtask-box ${s.done ? 'done' : ''}`}>
                              {s.done && <Check size={9} strokeWidth={3} />}
                            </span>
                            <span>{s.title}</span>
                          </button>
                        ))}
                        <span className="subtask-seg-wrap">
                          <span className="subtask-seg-bar" aria-hidden="true">
                            {t.subtasks.map((s) => (
                              <i key={s.id} className={s.done ? 'done' : ''} />
                            ))}
                          </span>
                          <span className="tabular meta-count">{doneSubs}/{t.subtasks.length}</span>
                        </span>
                      </div>
                    )}
                  </div>

                  {(t.estimatedMin || spent > 0) && (
                    <div className="todo-trailing tabular">
                      {t.estimatedMin ? (
                        <>
                          <span className="todo-dur-text">
                            {spent > 0 ? `${Math.round(spent / 60)}/${t.estimatedMin}m` : `${t.estimatedMin}m`}
                          </span>
                          {spent > 0 && (
                            <span className="mini-est-track">
                              <span
                                className="mini-est-fill"
                                style={{
                                  width: `${Math.min(100, Math.round((spent / 60 / t.estimatedMin) * 100))}%`,
                                  background: spent / 60 > t.estimatedMin ? 'var(--amber)' : 'var(--accent)',
                                }}
                              />
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="todo-dur-text">{fmtDurationShort(spent)}</span>
                      )}
                    </div>
                  )}

                  <div className="todo-actions">
                    {t.status !== 'done' && (
                      <>
                        <button
                          className={`icon-btn sm ${t.id !== undefined && activeFocusTaskIds.has(t.id) ? 'scheduled-active' : ''}`}
                          title={
                            focus
                              ? (t.id !== undefined && activeFocusTaskIds.has(t.id) ? '正在本轮专注中，点击查看' : '加入当前并行专注')
                              : '立即专注该任务'
                          }
                          onClick={() => void beginFocus(t)}
                        >
                          {focus && (t.id === undefined || !activeFocusTaskIds.has(t.id)) ? <Plus size={14} /> : <Play size={14} />}
                        </button>
                        <button
                          className={`icon-btn sm ${nextEv ? 'scheduled-active' : ''}`}
                          title={nextEv ? `已排程于 ${format(nextEv.startAt, 'M/d HH:mm')}，点击调整` : '安排到日程'}
                          onClick={() => openScheduleModal(t)}
                        >
                          <CalendarPlus size={14} />
                        </button>
                      </>
                    )}
                    <button className="icon-btn sm danger" title="删除任务" onClick={() => void handleDelete(t)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      ) : (
        <div className="kanban-grid">
          {([['todo', '待办'], ['doing', '进行中'], ['done', '已完成']] as [TaskStatus, string][]).map(([col, label]) => {
            const colTasks = filtered.filter((t) => t.status === col)
            return (
              <div className="kanban-col" key={col}>
                <div className="kanban-col-head">
                  <span>{label}</span>
                  <span className="badge">{colTasks.length}</span>
                </div>
                {colTasks.length === 0 ? (
                  <div style={{ padding: '24px 8px', textAlign: 'center', fontSize: 12, color: 'var(--text-faint)' }}>
                    暂无任务
                  </div>
                ) : (
                  colTasks.map((t) => {
                    const proj = t.projectId !== undefined ? projects.find((p) => p.id === t.projectId) : undefined
                    const nextEv = col !== 'done' && t.id !== undefined ? taskScheduleMap.get(t.id)?.nextEvent ?? null : null
                    return (
                      <div className="kanban-card" key={t.id} onClick={() => openEditor(t)}>
                        <div style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--text-strong)' }}>{t.title}</div>
                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                          <span className={`badge prio-${t.priority}`}>{PRIORITY_LABEL[t.priority]}</span>
                          {proj && (
                            <span className="badge">
                              <span className="proj-dot" style={{ background: proj.color, width: 6, height: 6 }} />
                              {proj.name}
                            </span>
                          )}
                          {t.estimatedMin && <span className="badge tabular">{t.estimatedMin}m</span>}
                          {nextEv && (
                            <span className="badge accent tabular">
                              <Calendar size={10} />
                              {isToday(nextEv.startAt) ? fmtTime(nextEv.startAt) : format(nextEv.startAt, 'M/d HH:mm')}
                            </span>
                          )}
                        </div>
                        <div className="kanban-card-actions" onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: 'flex', gap: 2 }}>
                            {col !== 'todo' && (
                              <button
                                className="icon-btn sm"
                                title="向左移动"
                                onClick={() => void updateTask(t.id!, { status: col === 'done' ? 'doing' : 'todo', completedAt: undefined })}
                              >
                                <ArrowLeft size={13} />
                              </button>
                            )}
                            {col !== 'done' && (
                              <button
                                className="icon-btn sm"
                                title="向右移动"
                                onClick={() =>
                                  col === 'doing' ? void completeTask(t.id!) : void updateTask(t.id!, { status: 'doing' })
                                }
                              >
                                <ArrowRight size={13} />
                              </button>
                            )}
                          </div>
                          {col !== 'done' && (
                            <div style={{ display: 'flex', gap: 2 }}>
                              <button
                                className={`icon-btn sm ${nextEv ? 'scheduled-active' : ''}`}
                                title={nextEv ? '调整日程排期' : '安排到日程'}
                                onClick={() => openScheduleModal(t)}
                              >
                                <CalendarPlus size={13} />
                              </button>
                              <button className="icon-btn sm" title="开始专注" onClick={() => void beginFocus(t)}>
                                <Play size={13} />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* 右侧详情抽屉 */}
      <TaskEditorDrawer
        task={editing}
        onClose={() => setEditing(null)}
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
