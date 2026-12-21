import { useMemo, useState } from 'react'
import { Check, FileBarChart2, FolderKanban, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { filterEntriesInRange, getRangeBounds, sumDurationSec } from '../domain/analytics'
import { useTodayStart } from '../hooks/useTodayStart'
import { CATEGORY_LABEL, PRIORITY_LABEL, fmtCurrency, fmtDate, fmtDurationShort, fmtTime } from '../domain/time'

interface Props {
  projectId: number
}

export default function ProjectDetailPage({ projectId }: Props) {
  const projects = useStore((s) => s.projects)
  const tasks = useStore((s) => s.tasks)
  const entries = useStore((s) => s.entries)
  const focus = useStore((s) => s.focus)
  const currencySymbol = useStore((s) => s.settings.currencySymbol)
  const defaultMin = useStore((s) => s.settings.focusPresets[0] || 25)
  const addTask = useStore((s) => s.addTask)
  const completeTask = useStore((s) => s.completeTask)
  const updateTask = useStore((s) => s.updateTask)
  const deleteProject = useStore((s) => s.deleteProject)
  const restoreProject = useStore((s) => s.restoreProject)
  const startFocus = useStore((s) => s.startFocus)

  const navigate = useUIStore((s) => s.navigate)
  const setAnalyticsTab = useUIStore((s) => s.setAnalyticsTab)
  const openProjectModal = useUIStore((s) => s.openProjectModal)
  const todayStart = useTodayStart()

  const [quickTitle, setQuickTitle] = useState('')

  const project = projects.find((p) => p.id === projectId)
  const projTasks = useMemo(() => tasks.filter((t) => t.projectId === projectId), [tasks, projectId])
  const projEntries = useMemo(
    () => entries.filter((e) => e.projectId === projectId).sort((a, b) => b.startAt - a.startAt),
    [entries, projectId],
  )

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

  const handleQuickAdd = async () => {
    const title = quickTitle.trim()
    if (!title) return
    await addTask({
      title,
      projectId,
      priority: 'medium',
      status: 'todo',
      tags: [],
      subtasks: [],
      recurrence: 'none',
      createdAt: Date.now(),
    })
    setQuickTitle('')
    showToast(`已添加到「${project.name}」`, { variant: 'success' })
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
          <div className="card-title" style={{ marginBottom: 12 }}>项目任务</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <input
              className="input sm"
              placeholder={`添加任务到「${project.name}」…`}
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
              {projTasks.map((t) => (
                <div className={`todo-row compact ${t.status === 'done' ? 'done' : ''}`} key={t.id}>
                  <button
                    className={`todo-check ${t.status === 'done' ? 'done' : ''}`}
                    onClick={() => (t.status === 'done' ? void updateTask(t.id!, { status: 'todo', completedAt: undefined }) : void completeTask(t.id!))}
                  >
                    {t.status === 'done' && <Check size={11} strokeWidth={2.5} />}
                  </button>
                  <div className="todo-main">
                    <div className="todo-title">{t.title}</div>
                    <div className="todo-meta">
                      <span className={`badge prio-${t.priority}`}>{PRIORITY_LABEL[t.priority]}</span>
                      {t.estimatedMin && <span className="badge tabular">{t.estimatedMin}m</span>}
                    </div>
                  </div>
                  {t.status !== 'done' && (
                    <button
                      className="icon-btn sm"
                      title="开始专注"
                      onClick={async () => {
                        if (focus) { navigate({ type: 'focus' }); return }
                        await startFocus({ mode: 'countdown', plannedMin: t.estimatedMin || defaultMin, taskId: t.id })
                        navigate({ type: 'focus' })
                      }}
                    >
                      <Play size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card card-pad">
          <div className="card-title" style={{ marginBottom: 12 }}>最近时间记录</div>
          {projEntries.length === 0 ? (
            <EmptyState icon={FileBarChart2} title="暂无时间记录" hint="关联该项目进行专注后，记录会自动汇总到这里" />
          ) : (
            projEntries.slice(0, 12).map((e) => (
              <div className="entry-row" key={e.id} style={{ paddingInline: 4 }}>
                <div className="entry-bar" style={{ background: `var(--cat-${e.category})` }} />
                <div className="entry-main">
                  <div className="entry-title truncate">{e.note || CATEGORY_LABEL[e.category]}</div>
                  <div className="entry-sub">{fmtDate(e.startAt, 'M/d')} {fmtTime(e.startAt)}–{fmtTime(e.endAt)} · {CATEGORY_LABEL[e.category]}</div>
                </div>
                <div className="entry-dur">{fmtDurationShort(e.durationSec)}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
