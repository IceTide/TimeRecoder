import { useMemo, useState } from 'react'
import { format } from 'date-fns'
import {
  Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import {
  BarChart3, Download, FolderOpen, History, Pencil, PieChart as PieIcon, Plus, Search, Trash2,
} from 'lucide-react'
import EmptyState from '../../components/EmptyState'
import ChartTooltip from '../../components/ChartTooltip'
import Modal from '../../components/Modal'
import { MiniRing, MiniSparkBars, SplitDuration, StreakDots } from '../../components/DataVisuals'
import { useStore } from '../../store/useStore'
import { useUIStore } from '../../store/useUIStore'
import { showToast } from '../../store/useToastStore'
import { useTodayStart } from '../../hooks/useTodayStart'
import {
  aggregateByCategory, aggregateByProject, buildHeatmap, buildTrendSeries,
  calcDeltaPct, entriesToCsv, filterEntriesInRange, getRangeBounds, safePct, sumDurationSec,
  type RangeKey,
} from '../../domain/analytics'
import { exportReport } from '../../domain/reportExport'
import { computeFocusStreaks, recentActiveDays } from '../../domain/streak'
import { formatFocusAppSummary } from '../../domain/focusApps'
import { CATEGORY_COLOR, CATEGORY_LABEL, CATEGORY_LIST, fmtDate, fmtDuration, fmtDurationShort, fmtFriendlyDay, fmtTime } from '../../domain/time'
import type { TimeCategory, TimeEntry } from '../../types'

function DeltaBadge({ value }: { value: number | null }) {
  if (value === null || value === 0) return null
  return (
    <span className={`badge ${value > 0 ? 'green' : 'amber'}`}>
      {value > 0 ? `+${value}%` : `${value}%`}
    </span>
  )
}

export default function OverviewTab() {
  const entries = useStore((s) => s.entries)
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const addEntry = useStore((s) => s.addEntry)
  const updateEntry = useStore((s) => s.updateEntry)
  const deleteEntry = useStore((s) => s.deleteEntry)
  const restoreEntry = useStore((s) => s.restoreEntry)
  const recordCorrection = useStore((s) => s.recordCorrection)
  const navigate = useUIStore((s) => s.navigate)
  const todayStart = useTodayStart()

  const [range, setRange] = useState<RangeKey>('week')
  const [ledgerQuery, setLedgerQuery] = useState('')
  const [catFilter, setCatFilter] = useState<TimeCategory | 'all'>('all')
  const [editing, setEditing] = useState<TimeEntry | null>(null)

  const bounds = useMemo(() => getRangeBounds(range, todayStart), [range, todayStart])
  const scoped = useMemo(
    () => filterEntriesInRange(entries, bounds.from, bounds.to).sort((a, b) => b.startAt - a.startAt),
    [entries, bounds],
  )
  const prevScoped = useMemo(
    () => (bounds.prevFrom !== null && bounds.prevTo !== null ? filterEntriesInRange(entries, bounds.prevFrom, bounds.prevTo) : []),
    [entries, bounds],
  )

  const totalSec = useMemo(() => sumDurationSec(scoped), [scoped])
  const prevTotalSec = useMemo(() => sumDurationSec(prevScoped), [prevScoped])
  const focusSec = useMemo(() => sumDurationSec(scoped.filter((e) => e.category === 'focus')), [scoped])
  const prevFocusSec = useMemo(() => sumDurationSec(prevScoped.filter((e) => e.category === 'focus')), [prevScoped])
  const doneTasks = useMemo(
    () => tasks.filter((t) => t.status === 'done' && t.completedAt && t.completedAt >= bounds.from && t.completedAt <= bounds.to).length,
    [tasks, bounds],
  )

  const byCategory = useMemo(() => aggregateByCategory(scoped), [scoped])
  const byProject = useMemo(() => aggregateByProject(scoped, projects), [scoped, projects])
  const trendData = useMemo(() => buildTrendSeries(scoped, range === 'today' ? 'hourly' : 'daily'), [scoped, range])
  const heatWeeks = useMemo(() => buildHeatmap(entries, 26), [entries])
  const heatSummary = useMemo(() => {
    const flat = heatWeeks.flat().filter((d) => d.level >= 0)
    const activeDays = flat.filter((d) => d.sec > 0).length
    const totalHeatSec = flat.reduce((s, d) => s + d.sec, 0)
    return { activeDays, totalHeatSec }
  }, [heatWeeks])

  const focusDays = useMemo(
    () => entries.filter((e) => e.category === 'focus' && e.durationSec > 0).map((e) => fmtDate(e.startAt, 'yyyy-MM-dd')),
    [entries],
  )
  const streak = useMemo(() => computeFocusStreaks(focusDays), [focusDays])
  const recentDays = useMemo(() => recentActiveDays(focusDays, 7), [focusDays])
  const focusPct = safePct(focusSec, totalSec)
  const taskCompletionPct = safePct(doneTasks, Math.max(1, doneTasks + tasks.filter((t) => t.status !== 'done').length))

  const filteredLedger = useMemo(() => {
    const q = ledgerQuery.trim().toLowerCase()
    return scoped.filter((e) => {
      if (catFilter !== 'all' && e.category !== catFilter) return false
      if (!q) return true
      const taskTitle = e.taskId !== undefined ? (tasks.find((t) => t.id === e.taskId)?.title ?? '') : ''
      const projName = e.projectId !== undefined ? (projects.find((p) => p.id === e.projectId)?.name ?? '') : ''
      const appsText = e.appBreakdown?.map((a) => a.app).join(' ') ?? ''
      return `${taskTitle} ${projName} ${e.note ?? ''} ${appsText}`.toLowerCase().includes(q)
    })
  }, [scoped, catFilter, ledgerQuery, tasks, projects])

  const handleInlineCategory = async (entry: TimeEntry, nextCat: TimeCategory) => {
    if (!entry.id || entry.category === nextCat) return
    if (entry.source === 'auto') {
      await recordCorrection({
        sourceApp: entry.sourceApp,
        sourceTitle: entry.sourceTitle,
        note: entry.note,
        fromCategory: entry.category,
        toCategory: nextCat,
      })
      showToast('已修改分类，本地智能归类已记录你的偏好', { variant: 'info' })
    }
    await updateEntry(entry.id, { category: nextCat })
  }

  const handleDeleteEntry = async (entry: TimeEntry) => {
    if (!entry.id) return
    const snapshot = await deleteEntry(entry.id)
    showToast('已删除时间记录', {
      action: snapshot ? { label: '撤销', onClick: () => restoreEntry(snapshot) } : undefined,
    })
  }

  const saveEntry = async () => {
    if (!editing || editing.endAt <= editing.startAt) {
      showToast('结束时间需晚于开始时间', { variant: 'warning' })
      return
    }
    const durationSec = Math.round((editing.endAt - editing.startAt) / 1000)
    if (editing.id) {
      const before = entries.find((e) => e.id === editing.id)
      if (before && before.source === 'auto' && before.category !== editing.category) {
        await recordCorrection({
          sourceApp: before.sourceApp,
          sourceTitle: before.sourceTitle,
          note: before.note,
          fromCategory: before.category,
          toCategory: editing.category,
        })
      }
      await updateEntry(editing.id, { ...editing, durationSec })
      showToast('记录已更新', { variant: 'success' })
    } else {
      await addEntry({ ...editing, durationSec, createdAt: Date.now() })
      showToast('已补录时间记录', { variant: 'success' })
    }
    setEditing(null)
  }

  const exportCsv = async () => {
    if (!scoped.length) { showToast('当前范围暂无数据可导出', { variant: 'warning' }); return }
    await exportReport({
      kind: 'csv',
      csv: entriesToCsv(scoped, projects, tasks),
      fileBase: `时间明细_${range}_${fmtDate(todayStart, 'yyyyMMdd')}`,
    })
    showToast('CSV 明细已导出', { variant: 'success' })
  }

  return (
    <div>
      <div className="toolbar">
        <div className="segmented">
          {([['today', '今日'], ['week', '本周'], ['month', '本月'], ['last30', '近30天']] as [RangeKey, string][]).map(([k, l]) => (
            <button key={k} className={range === k ? 'active' : ''} onClick={() => setRange(k)}>{l}</button>
          ))}
        </div>
        <div className="toolbar-spacer" />
        <button className="btn ghost sm" onClick={() => void exportCsv()}>
          <Download size={14} />导出 CSV
        </button>
        <button
          className="btn sm"
          onClick={() => {
            const end = Date.now()
            setEditing({
              category: 'focus',
              startAt: end - 3600_000,
              endAt: end,
              durationSec: 3600,
              source: 'manual',
              createdAt: end,
            })
          }}
        >
          <Plus size={14} />补录时间
        </button>
      </div>

      {/* KPI with Unified Typography & Balanced Micro Visuals */}
      <div className="kpi-grid">
        <div className="card kpi-card kpi-visual">
          <div className="kpi-main">
            <span className="kpi-label">总记录时长</span>
            <SplitDuration sec={totalSec} size={26} />
            <span className="kpi-sub">
              <span>{scoped.length} 条</span>
              <DeltaBadge value={calcDeltaPct(totalSec, prevTotalSec)} />
            </span>
          </div>
          <MiniSparkBars values={trendData.map((d) => d.min)} height={34} />
        </div>
        <div className="card kpi-card kpi-visual">
          <div className="kpi-main">
            <span className="kpi-label">深度专注</span>
            <SplitDuration sec={focusSec} size={26} />
            <span className="kpi-sub">
              <span>占比 {focusPct}%</span>
              <DeltaBadge value={calcDeltaPct(focusSec, prevFocusSec)} />
            </span>
          </div>
          <MiniRing pct={focusPct} size={44} strokeWidth={4} label={`${focusPct}%`} />
        </div>
        <div className="card kpi-card">
          <div className="kpi-main">
            <span className="kpi-label">连续专注</span>
            <span className="split-dur tabular" style={{ fontSize: 26 }}>
              <strong>{streak.current}</strong>
              <em style={{ fontSize: 13 }}>天</em>
            </span>
            <div className="kpi-streak-row">
              <StreakDots days={recentDays} />
              <span className="kpi-best tabular">最佳 {streak.best} 天</span>
            </div>
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-main">
            <span className="kpi-label">完成任务</span>
            <span className="split-dur tabular" style={{ fontSize: 26 }}>
              <strong>{doneTasks}</strong>
              <em style={{ fontSize: 13 }}>项</em>
            </span>
            <div className="kpi-task-bar-wrap">
              <div className="progress-track hairline">
                <div className="progress-fill green" style={{ width: `${taskCompletionPct}%` }} />
              </div>
              <span className="kpi-sub">{bounds.label}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="charts-grid">
        <div className="card chart-card">
          <div className="card-title">时间构成</div>
          <div className="card-sub">按活动类别统计</div>
          {byCategory.length ? (
            <>
              <div className="donut-stage">
                <ResponsiveContainer width="100%" height={206} debounce={100}>
                  <PieChart>
                    <Pie data={byCategory} dataKey="min" nameKey="name" innerRadius={64} outerRadius={88} paddingAngle={byCategory.length > 1 ? 3 : 0} cornerRadius={byCategory.length > 1 ? 4 : 0} stroke="none">
                      {byCategory.map((d) => <Cell key={d.key} fill={d.color} />)}
                    </Pie>
                    <Tooltip content={<ChartTooltip valueFormatter={(v) => `${v} 分钟`} />} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="donut-center" aria-hidden="true">
                  <SplitDuration sec={totalSec} size={22} />
                  <span>总投入</span>
                </div>
              </div>
              <div className="chart-legend-grid">
                {byCategory.map((d) => (
                  <div className="legend-grid-item" key={d.key}>
                    <i style={{ background: d.color }} />
                    <span className="legend-name">{d.name}</span>
                    <strong className="tabular">{fmtDurationShort(d.sec)}</strong>
                    <em className="tabular">{d.pct}%</em>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <EmptyState icon={PieIcon} title="暂无类别数据" hint="完成专注或手动补录后，这里将展示各类时间构成" />
          )}
        </div>

        <div className="card chart-card">
          <div className="card-title">{range === 'today' ? '今日时段分布' : '每日投入趋势'}</div>
          <div className="card-sub">单位：分钟</div>
          {trendData.length ? (
            <ResponsiveContainer width="100%" height={268} debounce={100}>
              <BarChart data={trendData} margin={{ top: 12, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="overviewBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.88} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.64} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-soft)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
                <Tooltip
                  cursor={{ fill: 'var(--surface-hover)', opacity: 0.4 }}
                  content={<ChartTooltip valueFormatter={(v) => `${v} 分钟`} />}
                />
                <Bar dataKey="min" name="投入" fill="url(#overviewBarGrad)" radius={[6, 6, 2, 2]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState icon={BarChart3} title="暂无趋势数据" hint="持续记录几天时间后将呈现清晰曲线" />
          )}
        </div>
      </div>

      {/* Symmetric Bento Row: Heatmap + Project Distribution */}
      <div className="analytics-bento-row">
        <div className="card chart-card heat-bento-card">
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div className="card-title">专注热力图</div>
                <div className="card-sub">最近 26 周每日专注投入强度</div>
              </div>
              <div className="heat-legend">
                <span>少</span>
                {[0, 1, 2, 3, 4].map((lv) => <i key={lv} className={`heat-cell lv-${lv}`} />)}
                <span>多</span>
              </div>
            </div>
            <div className="heatmap-wrap">
              <div className="heat-weekdays">
                <span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span>
              </div>
              <div className="heat-grid">
                {heatWeeks.map((week, wi) => (
                  <div className="heat-col" key={wi}>
                    {week.map((d) => (
                      <div
                        key={d.key}
                        className={`heat-cell lv-${d.level}`}
                        title={d.level < 0 ? '' : `${d.key} · 专注 ${fmtDuration(d.sec)}`}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="heat-stats-bar">
            <div>
              <span>近 26 周活跃</span>
              <span className="split-dur tabular" style={{ fontSize: 16 }}><strong>{heatSummary.activeDays}</strong><em style={{ fontSize: 11 }}>天</em></span>
            </div>
            <div>
              <span>最长连续</span>
              <span className="split-dur tabular" style={{ fontSize: 16 }}><strong>{streak.best}</strong><em style={{ fontSize: 11 }}>天</em></span>
            </div>
            <div>
              <span>累计深度专注</span>
              <SplitDuration sec={heatSummary.totalHeatSec} size={16} accent />
            </div>
          </div>
        </div>

        <div className="card chart-card proj-bento-card">
          <div>
            <div className="card-title">项目投入分布</div>
            <div className="card-sub" style={{ marginBottom: 12 }}>点击任意项目进入工作区</div>
            {byProject.length ? (
              <div className="proj-rank-list">
                {byProject.map((p) => (
                  <button
                    key={p.name}
                    className="proj-rank-item"
                    onClick={() => p.id !== undefined && navigate({ type: 'project', id: p.id })}
                  >
                    <div className="proj-rank-top">
                      <span className="proj-rank-name">
                        <span className="proj-dot" style={{ background: p.color }} />
                        <span className="truncate">{p.name}</span>
                      </span>
                      <span className="proj-rank-val tabular">
                        <SplitDuration sec={p.sec} size={14} />
                        <small>{p.pct}%</small>
                      </span>
                    </div>
                    <div className="proj-rank-track">
                      <span className="proj-rank-fill" style={{ width: `${Math.max(2, p.pct)}%`, background: p.color }} />
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <EmptyState icon={FolderOpen} title="暂无项目数据" hint="为任务或专注关联项目后即可查看分布" />
            )}
          </div>
        </div>
      </div>

      {/* Ledger */}
      <div className="card" style={{ overflow: 'hidden' }}>
        <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <div className="card-title">时间明细账本</div>
            <div className="card-sub">共 {filteredLedger.length} 条 · 行内改自动记录分类可触发本地学习</div>
          </div>
          <select className="select sm" style={{ width: 106 }} value={catFilter} onChange={(e) => setCatFilter(e.target.value as TimeCategory | 'all')}>
            <option value="all">全部类别</option>
            {CATEGORY_LIST.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </select>
          <div style={{ position: 'relative', width: 180 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-faint)', pointerEvents: 'none' }} />
            <input className="input sm" style={{ paddingLeft: 28 }} placeholder="搜索备注/任务…" value={ledgerQuery} onChange={(e) => setLedgerQuery(e.target.value)} />
          </div>
        </div>

        {filteredLedger.length === 0 ? (
          <EmptyState icon={History} title="没有匹配的时间记录" hint="完成专注、开启自动追踪或点击「补录时间」开始记录" />
        ) : (
          filteredLedger.map((e) => {
            const task = e.taskId !== undefined ? tasks.find((t) => t.id === e.taskId) : undefined
            const proj = e.projectId !== undefined ? projects.find((p) => p.id === e.projectId) : undefined
            return (
              <div className="entry-row" key={e.id}>
                <div className="entry-bar" style={{ background: `var(--cat-${e.category})` }} />
                <div className="entry-main">
                  <div className="entry-title truncate">{task?.title || e.note || CATEGORY_LABEL[e.category]}</div>
                  <div className="entry-sub">
                    {fmtFriendlyDay(e.startAt)} {fmtTime(e.startAt)}–{fmtTime(e.endAt)}
                    {proj ? ` · ${proj.name}` : ''}
                    {` · ${e.source === 'focus' ? '专注' : e.source === 'manual' ? '手动' : '自动'}`}
                  </div>
                  {e.appBreakdown && e.appBreakdown.length > 0 && (
                    <div className="entry-apps" title={formatFocusAppSummary(e.appBreakdown, 12)}>
                      {e.appBreakdown.slice(0, 4).map((item) => (
                        <span className="entry-app-chip tabular" key={`${e.id}-${item.app.toLowerCase()}`}>
                          <span className="entry-app-dot" style={{ background: CATEGORY_COLOR[item.category] }} />
                          <span className="truncate">{item.app}</span>
                          <em>{fmtDurationShort(item.durationSec)}</em>
                        </span>
                      ))}
                      {e.appBreakdown.length > 4 && (
                        <span className="entry-app-more tabular">+{e.appBreakdown.length - 4}</span>
                      )}
                    </div>
                  )}
                </div>
                <select
                  className="select sm"
                  style={{ width: 82 }}
                  value={e.category}
                  aria-label="修改分类"
                  onChange={(ev) => void handleInlineCategory(e, ev.target.value as TimeCategory)}
                >
                  {CATEGORY_LIST.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                </select>
                <div className="entry-dur">{fmtDurationShort(e.durationSec)}</div>
                <button className="icon-btn sm" title="编辑" onClick={() => setEditing({ ...e })}>
                  <Pencil size={14} />
                </button>
                <button className="icon-btn sm danger" title="删除" onClick={() => void handleDeleteEntry(e)}>
                  <Trash2 size={14} />
                </button>
              </div>
            )
          })
        )}
      </div>

      {editing && (
        <Modal
          title={editing.id ? '编辑时间记录' : '补录时间记录'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setEditing(null)}>取消</button>
              <button className="btn" onClick={() => void saveEntry()}>保存</button>
            </>
          }
        >
          <div className="field-row">
            <div className="field">
              <label>类别</label>
              <select className="select" value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value as TimeCategory })}>
                {CATEGORY_LIST.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
              </select>
            </div>
            <div className="field">
              <label>项目</label>
              <select className="select" value={editing.projectId ?? ''} onChange={(e) => setEditing({ ...editing, projectId: e.target.value ? Number(e.target.value) : undefined })}>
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
                  if (!isNaN(v)) setEditing({ ...editing, startAt: v })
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
            <label>备注</label>
            <input className="input" value={editing.note ?? ''} placeholder="这段时间做了什么？" onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
          </div>
        </Modal>
      )}
    </div>
  )
}
