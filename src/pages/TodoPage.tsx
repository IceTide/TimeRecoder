import { useMemo, useState } from 'react'
import { isToday, startOfDay } from 'date-fns'
import {
  ArrowLeft, ArrowRight, CalendarPlus, Check, Columns3, List,
  ListTodo, Play, Plus, Search, Trash2, X,
} from 'lucide-react'
import Drawer from '../components/Drawer'
import EmptyState from '../components/EmptyState'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import {
  extractPreviewTokens, matchProjectByName, newSubtaskId, parseTaskInput, RECURRENCE_LABEL,
} from '../domain/taskInput'
import { CATEGORY_LABEL, PRIORITY_LABEL, fmtDate, fmtDurationShort, fmtTime } from '../domain/time'
import type { Priority, Recurrence, Subtask, Task, TaskStatus } from '../types'

type FilterKey = 'all' | 'today' | TaskStatus
type SortKey = 'priority' | 'due' | 'newest' | 'estimate'

const emptyTask = (): Task => ({
  title: '',
  priority: 'medium',
  status: 'todo',
  tags: [],
  subtasks: [],
  recurrence: 'none',
  createdAt: Date.now(),
})

export default function TodoPage() {
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const entries = useStore((s) => s.entries)
  const focus = useStore((s) => s.focus)
  const defaultMin = useStore((s) => s.settings.focusPresets[0] || 25)
  const addTask = useStore((s) => s.addTask)
  const updateTask = useStore((s) => s.updateTask)
  const completeTask = useStore((s) => s.completeTask)
  const deleteTask = useStore((s) => s.deleteTask)
  const restoreTask = useStore((s) => s.restoreTask)
  const addEvent = useStore((s) => s.addEvent)
  const startFocus = useStore((s) => s.startFocus)
  const navigate = useUIStore((s) => s.navigate)

  const [viewMode, setViewMode] = useState<'list' | 'kanban'>('list')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [projectFilter, setProjectFilter] = useState<number | 'all' | 'none'>('all')
  const [tagFilter, setTagFilter] = useState('')
  const [sortBy, setSortBy] = useState<SortKey>('priority')
  const [query, setQuery] = useState('')
  const [quick, setQuick] = useState('')
  const [editing, setEditing] = useState<Task | null>(null)
  const [newSubText, setNewSubText] = useState('')
  const [newTagText, setNewTagText] = useState('')

  const allTags = useMemo(
    () => Array.from(new Set(tasks.flatMap((t) => t.tags ?? []))).sort(),
    [tasks],
  )
  const previewTokens = useMemo(() => extractPreviewTokens(quick, projects), [quick, projects])
  const todayStart = startOfDay(Date.now()).getTime()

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
    id === undefined ? 0 : entries.filter((e) => e.taskId === id).reduce((s, e) => s + e.durationSec, 0)

  const quickAdd = async () => {
    if (!quick.trim()) return
    const parsed = parseTaskInput(quick)
    const proj = matchProjectByName(projects, parsed.projectName)
    await addTask({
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
    setQuick('')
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
      navigate({ type: 'focus' })
      showToast('当前已有进行中的专注', { variant: 'warning' })
      return
    }
    await startFocus({ mode: 'countdown', plannedMin: t.estimatedMin || defaultMin, taskId: t.id })
    if (t.id && t.status === 'todo') await updateTask(t.id, { status: 'doing' })
    navigate({ type: 'focus' })
    showToast(`已开始专注「${t.title}」`, { variant: 'success' })
  }

  const scheduleToday = async (t: Task) => {
    const start = Math.max(Date.now(), todayStart + 9 * 3600_000)
    const rounded = Math.ceil(start / (30 * 60_000)) * 30 * 60_000
    const durMin = Math.max(15, Math.min(180, t.estimatedMin || 60))
    await addEvent({
      title: t.title,
      type: 'task',
      taskId: t.id,
      projectId: t.projectId,
      startAt: rounded,
      endAt: rounded + durMin * 60_000,
    })
    showToast(`已安排到今日 ${fmtTime(rounded)}`, {
      variant: 'success',
      action: { label: '去日程', onClick: () => navigate({ type: 'schedule' }) },
    })
  }

  const saveEditing = async () => {
    if (!editing || !editing.title.trim()) {
      showToast('请填写任务标题', { variant: 'warning' })
      return
    }
    const clean: Task = {
      ...editing,
      title: editing.title.trim(),
      subtasks: (editing.subtasks ?? []).filter((s) => s.title.trim()),
    }
    if (editing.id) {
      const prev = tasks.find((t) => t.id === editing.id)
      if (clean.status === 'done' && prev?.status !== 'done') {
        await updateTask(editing.id, { ...clean, status: prev?.status ?? 'todo' })
        await completeTask(editing.id)
      } else {
        await updateTask(editing.id, clean)
      }
      showToast('任务已更新', { variant: 'success' })
    } else {
      await addTask({ ...clean, createdAt: Date.now() })
      showToast('任务已创建', { variant: 'success' })
    }
    setEditing(null)
  }

  const openEditor = (t: Task) => {
    setEditing({ ...t, subtasks: [...(t.subtasks ?? [])], tags: [...(t.tags ?? [])] })
    setNewSubText('')
    setNewTagText('')
  }

  const editHistory = useMemo(
    () => (editing?.id ? entries.filter((e) => e.taskId === editing.id).sort((a, b) => b.startAt - a.startAt) : []),
    [editing?.id, entries],
  )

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
            onChange={(e) => setQuick(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void quickAdd() }}
          />
          <button className="btn sm" disabled={!quick.trim()} onClick={() => void quickAdd()}>
            添加
          </button>
        </div>
        {previewTokens.length > 0 && (
          <div className="preview-tokens">
            {previewTokens.map((tok, i) => (
              <span key={i} className="badge preview-chip">{tok.label}</span>
            ))}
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
                          {overdue ? '已逾期 · ' : dueToday ? '今日 ' : ''}{fmtDate(t.dueDate, 'M/d')}
                        </span>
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
                        <button className="icon-btn sm" title="立即专注该任务" onClick={() => void beginFocus(t)}>
                          <Play size={14} />
                        </button>
                        <button className="icon-btn sm" title="安排到今日日程" onClick={() => void scheduleToday(t)}>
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
                            <button className="icon-btn sm" title="开始专注" onClick={() => void beginFocus(t)}>
                              <Play size={13} />
                            </button>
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
      {editing && (
        <Drawer
          title={editing.id ? '任务详情' : '新建任务'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <div>
                {editing.id && (
                  <button className="btn danger" onClick={() => void handleDelete(editing)}>
                    <Trash2 size={13} />删除
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn ghost" onClick={() => setEditing(null)}>取消</button>
                <button className="btn" onClick={() => void saveEditing()}>保存</button>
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
            <label>截止日期</label>
            <input
              className="input"
              type="date"
              value={editing.dueDate ? fmtDate(editing.dueDate) : ''}
              onChange={(e) => setEditing({ ...editing, dueDate: e.target.value ? new Date(e.target.value).getTime() : undefined })}
            />
          </div>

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
                {editHistory.slice(0, 6).map((e) => (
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
                    <span>{fmtDate(e.startAt, 'M/d HH:mm')} · {CATEGORY_LABEL[e.category]}</span>
                    <span className="tabular">{fmtDurationShort(e.durationSec)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Drawer>
      )}
    </div>
  )
}
