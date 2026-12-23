import { useEffect, useMemo, useRef, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Copy, FileSpreadsheet, FileText, FileType, Image as ImageIcon, Loader2, Users } from 'lucide-react'
import EmptyState from '../../components/EmptyState'
import ChartTooltip from '../../components/ChartTooltip'
import { useStore } from '../../store/useStore'
import { showToast } from '../../store/useToastStore'
import { useTodayStart } from '../../hooks/useTodayStart'
import {
  aggregateByCategory, aggregateByTask, buildClientMarkdown, buildTrendSeries,
  entriesToCsv, filterEntriesInRange, getRangeBounds, safePct, sumDurationSec,
  type RangeKey,
} from '../../domain/analytics'
import { copyTextToClipboard, exportReport, type ExportKind } from '../../domain/reportExport'
import { fmtCurrency, fmtDate, fmtDuration, fmtDurationShort } from '../../domain/time'

interface Props {
  initialProjectId?: number | 'all'
}

export default function ClientReportTab({ initialProjectId = 'all' }: Props) {
  const entries = useStore((s) => s.entries)
  const projects = useStore((s) => s.projects)
  const tasks = useStore((s) => s.tasks)
  const currencySymbol = useStore((s) => s.settings.currencySymbol)
  const todayStart = useTodayStart()

  const [projectId, setProjectId] = useState<number | 'all'>(initialProjectId)
  const [range, setRange] = useState<RangeKey>('month')
  const [customFrom, setCustomFrom] = useState(fmtDate(todayStart - 13 * 86400_000))
  const [customTo, setCustomTo] = useState(fmtDate(todayStart))
  const [clientName, setClientName] = useState('')
  const [rateOverride, setRateOverride] = useState('')
  const [exporting, setExporting] = useState<ExportKind | null>(null)
  const sheetRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setProjectId(initialProjectId)
  }, [initialProjectId])

  const selectedProject = useMemo(() => projects.find((p) => p.id === projectId), [projects, projectId])

  useEffect(() => {
    setRateOverride(selectedProject?.hourlyRate ? String(selectedProject.hourlyRate) : '')
  }, [selectedProject])

  const bounds = useMemo(
    () => getRangeBounds(range, todayStart, new Date(customFrom).getTime(), new Date(customTo).getTime()),
    [range, todayStart, customFrom, customTo],
  )

  const scoped = useMemo(() => {
    const inRange = filterEntriesInRange(entries, bounds.from, bounds.to)
    return projectId === 'all' ? inRange : inRange.filter((e) => e.projectId === projectId)
  }, [entries, bounds, projectId])

  const totalSec = useMemo(() => sumDurationSec(scoped), [scoped])
  const focusSec = useMemo(() => sumDurationSec(scoped.filter((e) => e.category === 'focus')), [scoped])
  const byCategory = useMemo(() => aggregateByCategory(scoped), [scoped])
  const byTask = useMemo(() => aggregateByTask(scoped, tasks, projects), [scoped, tasks, projects])
  const byDay = useMemo(() => buildTrendSeries(scoped, 'daily'), [scoped])

  const notes = useMemo(() => {
    const set = new Set<string>()
    scoped.forEach((e) => { if (e.note?.trim()) set.add(e.note.trim()) })
    return Array.from(set).slice(0, 12)
  }, [scoped])

  const hourlyRate = Number(rateOverride) > 0 ? Number(rateOverride) : undefined
  const billable = hourlyRate ? (totalSec / 3600) * hourlyRate : null
  const subject = clientName.trim() || selectedProject?.name || '全部项目'

  const markdown = useMemo(
    () => buildClientMarkdown({ subject, rangeLabel: bounds.label, totalSec, focusSec, hourlyRate, currencySymbol, byTask, byCategory, byDay, notes }),
    [subject, bounds.label, totalSec, focusSec, hourlyRate, currencySymbol, byTask, byCategory, byDay, notes],
  )

  const handleExport = async (kind: ExportKind) => {
    if (exporting || totalSec <= 0) {
      if (totalSec <= 0) showToast('所选范围暂无数据可导出', { variant: 'warning' })
      return
    }
    setExporting(kind)
    try {
      const slug = subject.replace(/[\\/:*?"<>|]/g, '_')
      await exportReport({
        kind,
        node: sheetRef.current,
        markdown,
        csv: entriesToCsv(scoped, projects, tasks),
        fileBase: `客户报告_${slug}_${fmtDate(Date.now(), 'yyyyMMdd')}`,
      })
      showToast(`${kind.toUpperCase()} 报告已导出`, { variant: 'success' })
    } catch {
      showToast('导出失败，请重试', { variant: 'danger' })
    } finally {
      setExporting(null)
    }
  }

  return (
    <div>
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div className="field-row-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
          <div className="field">
            <label>客户 / 项目</label>
            <select
              className="select sm"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            >
              <option value="all">全部项目</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label>报告期间</label>
            <select className="select sm" value={range} onChange={(e) => setRange(e.target.value as RangeKey)}>
              <option value="month">本月</option>
              <option value="lastMonth">上月</option>
              <option value="last30">近 30 天</option>
              <option value="custom">自定义日期</option>
              <option value="all">全部时间</option>
            </select>
          </div>
          <div className="field">
            <label>报告标题</label>
            <input className="input sm" value={clientName} placeholder={selectedProject?.name || '全部项目'} onChange={(e) => setClientName(e.target.value)} />
          </div>
          <div className="field">
            <label>小时费率（{currencySymbol}/h）</label>
            <input className="input sm" type="number" min="0" value={rateOverride} placeholder="可选，用于费用估算" onChange={(e) => setRateOverride(e.target.value)} />
          </div>
        </div>

        {range === 'custom' && (
          <div className="field-row" style={{ marginTop: 12, maxWidth: 380 }}>
            <div className="field">
              <label>开始日期</label>
              <input className="input sm" type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </div>
            <div className="field">
              <label>结束日期</label>
              <input className="input sm" type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border-soft)', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button className="btn ghost sm" disabled={totalSec <= 0} onClick={async () => {
            const ok = await copyTextToClipboard(markdown)
            showToast(ok ? '已复制 Markdown 报告' : '复制失败', { variant: ok ? 'success' : 'warning' })
          }}>
            <Copy size={13} />复制 MD
          </button>
          <button className="btn ghost sm" disabled={!!exporting} onClick={() => void handleExport('markdown')}>
            {exporting === 'markdown' ? <Loader2 size={13} className="spin" /> : <FileText size={13} />}Markdown
          </button>
          <button className="btn ghost sm" disabled={!!exporting} onClick={() => void handleExport('csv')}>
            {exporting === 'csv' ? <Loader2 size={13} className="spin" /> : <FileSpreadsheet size={13} />}CSV
          </button>
          <button className="btn ghost sm" disabled={!!exporting} onClick={() => void handleExport('png')}>
            {exporting === 'png' ? <Loader2 size={13} className="spin" /> : <ImageIcon size={13} />}PNG
          </button>
          <button className="btn sm" disabled={!!exporting} onClick={() => void handleExport('pdf')}>
            {exporting === 'pdf' ? <Loader2 size={13} className="spin" /> : <FileType size={13} />}PDF
          </button>
        </div>
      </div>

      {totalSec <= 0 ? (
        <div className="card card-pad">
          <EmptyState icon={Users} title="所选范围暂无数据" hint="调整项目或时间范围后再生成可交付工时报告" />
        </div>
      ) : (
        <div className="report-sheet" ref={sheetRef}>
          <div className="report-sheet-head">
            <div>
              <div className="report-kicker">CLIENT REPORT</div>
              <div className="report-title">{subject}</div>
              <div style={{ fontSize: 13, color: 'var(--text-faint)', marginTop: 4 }}>{bounds.label}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-sub)' }}>TimeRecoder</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>{fmtDate(Date.now(), 'yyyy-MM-dd HH:mm')}</div>
            </div>
          </div>

          <div className="kpi-grid" style={{ marginBottom: 0 }}>
            <div className="card kpi-card"><span className="kpi-label">总投入工时</span><span className="kpi-value">{(totalSec / 3600).toFixed(2)}h</span><span className="kpi-sub">{fmtDuration(totalSec)}</span></div>
            <div className="card kpi-card"><span className="kpi-label">专注占比</span><span className="kpi-value accent">{safePct(focusSec, totalSec)}%</span><span className="kpi-sub">专注 {fmtDurationShort(focusSec)}</span></div>
            <div className="card kpi-card"><span className="kpi-label">工作项数量</span><span className="kpi-value">{byTask.length}</span><span className="kpi-sub">{scoped.length} 条记录</span></div>
            <div className="card kpi-card">
              <span className="kpi-label">{billable !== null ? '预计费用' : '涉及类别'}</span>
              <span className="kpi-value">{billable !== null ? fmtCurrency(billable, currencySymbol) : byCategory.length}</span>
              <span className="kpi-sub">{billable !== null && hourlyRate ? `费率 ${fmtCurrency(hourlyRate, currencySymbol)}/h` : '设置费率可自动核算'}</span>
            </div>
          </div>

          <div className="charts-grid" style={{ marginBottom: 0 }}>
            <div className="card chart-card">
              <div className="card-title" style={{ marginBottom: 12 }}>工作项明细</div>
              <div className="breakdown-list">
                {byTask.slice(0, 10).map((t, i) => (
                  <div key={`${t.title}-${i}`}>
                    <div className="breakdown-head">
                      <span className="truncate">{t.title}</span>
                      <span className="tabular" style={{ color: 'var(--text-faint)', whiteSpace: 'nowrap' }}>
                        {fmtDurationShort(t.sec)} · {t.pct}%
                      </span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${t.pct}%`, background: `var(--cat-${t.category})` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="card chart-card">
              <div className="card-title">类别分布</div>
              <ResponsiveContainer width="100%" height={200} debounce={100}>
                <PieChart>
                  <Pie data={byCategory} dataKey="sec" nameKey="name" innerRadius={50} outerRadius={78} paddingAngle={byCategory.length > 1 ? 3 : 0} cornerRadius={byCategory.length > 1 ? 4 : 0} stroke="none">
                    {byCategory.map((c) => <Cell key={c.key} fill={c.color} />)}
                  </Pie>
                  <Tooltip content={<ChartTooltip valueFormatter={(v) => fmtDuration(Number(v))} />} />
                </PieChart>
              </ResponsiveContainer>
              <div className="chart-legend">
                {byCategory.map((c) => <span key={c.key}><i style={{ background: c.color }} />{c.name} {fmtDurationShort(c.sec)}</span>)}
              </div>
            </div>
          </div>

          <div className="card chart-card">
            <div className="card-title" style={{ marginBottom: 10 }}>每日投入（分钟）</div>
            <ResponsiveContainer width="100%" height={210} debounce={100}>
              <BarChart data={byDay} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="clientBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.95} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.5} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-soft)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
                <Tooltip
                  cursor={{ fill: 'var(--surface-hover)', opacity: 0.45 }}
                  content={<ChartTooltip valueFormatter={(v) => `${v} 分钟`} />}
                />
                <Bar dataKey="min" name="投入" fill="url(#clientBarGrad)" radius={[5, 5, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  )
}
