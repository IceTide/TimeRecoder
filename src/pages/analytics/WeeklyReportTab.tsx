import { useMemo, useRef, useState } from 'react'
import { addDays, addWeeks, endOfWeek, getISOWeek, isSameDay, startOfWeek } from 'date-fns'
import {
  Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import {
  ChevronLeft, ChevronRight, Copy, FileBarChart2, FileText, FileType, Image as ImageIcon, Loader2, Sparkles,
} from 'lucide-react'
import EmptyState from '../../components/EmptyState'
import ChartTooltip from '../../components/ChartTooltip'
import { useStore } from '../../store/useStore'
import { showToast } from '../../store/useToastStore'
import {
  aggregateByCategory, aggregateByProject, buildWeeklyMarkdown, calcDeltaPct, filterEntriesInRange, safePct, sumDurationSec,
} from '../../domain/analytics'
import { copyTextToClipboard, exportReport, type ExportKind } from '../../domain/reportExport'
import { fmtDate, fmtDuration, fmtDurationShort } from '../../domain/time'

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

export default function WeeklyReportTab() {
  const entries = useStore((s) => s.entries)
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const sessions = useStore((s) => s.sessions)
  const goalMin = useStore((s) => s.settings.dailyFocusGoalMin)

  const [weekOffset, setWeekOffset] = useState(0)
  const [exporting, setExporting] = useState<ExportKind | null>(null)
  const sheetRef = useRef<HTMLDivElement>(null)

  const weekStart = useMemo(() => startOfWeek(addWeeks(new Date(), weekOffset), { weekStartsOn: 1 }), [weekOffset])
  const weekEnd = useMemo(() => endOfWeek(weekStart, { weekStartsOn: 1 }), [weekStart])
  const startMs = weekStart.getTime()
  const endMs = weekEnd.getTime()

  const scoped = useMemo(() => filterEntriesInRange(entries, startMs, endMs), [entries, startMs, endMs])
  const prevScoped = useMemo(
    () => filterEntriesInRange(entries, addWeeks(weekStart, -1).getTime(), startMs - 1),
    [entries, weekStart, startMs],
  )

  const totalSec = useMemo(() => sumDurationSec(scoped), [scoped])
  const focusSec = useMemo(() => sumDurationSec(scoped.filter((e) => e.category === 'focus')), [scoped])
  const prevFocusSec = useMemo(() => sumDurationSec(prevScoped.filter((e) => e.category === 'focus')), [prevScoped])
  const deltaPct = calcDeltaPct(focusSec, prevFocusSec)

  const sessionCount = useMemo(
    () => sessions.filter((s) => s.startAt >= startMs && s.startAt <= endMs).length,
    [sessions, startMs, endMs],
  )
  const doneTasks = useMemo(
    () => tasks.filter((t) => t.status === 'done' && t.completedAt && t.completedAt >= startMs && t.completedAt <= endMs).length,
    [tasks, startMs, endMs],
  )

  const byCategory = useMemo(() => aggregateByCategory(scoped), [scoped])
  const byProject = useMemo(() => aggregateByProject(scoped, projects), [scoped, projects])

  const daily = useMemo(
    () => WEEKDAYS.map((label, idx) => {
      const d = addDays(weekStart, idx)
      const sec = sumDurationSec(scoped.filter((e) => isSameDay(e.startAt, d) && e.category === 'focus'))
      const min = Math.round(sec / 60)
      return {
        key: fmtDate(d.getTime(), 'yyyy-MM-dd'),
        label,
        sec,
        min,
        reached: min >= goalMin,
      }
    }),
    [weekStart, scoped, goalMin],
  )

  const reachedDays = daily.filter((d) => d.reached).length
  const rangeLabel = `${fmtDate(startMs, 'yyyy年M月d日')} — ${fmtDate(endMs, 'yyyy年M月d日')}`
  const weekBadge = weekOffset === 0 ? '本周' : weekOffset < 0 ? `${-weekOffset} 周前` : `${weekOffset} 周后`

  const insights = useMemo(() => {
    if (totalSec <= 0) return ['本周暂无时间记录。']
    const trend = deltaPct === null ? '上周暂无可比数据' : deltaPct > 0 ? `较上周 +${deltaPct}%` : deltaPct < 0 ? `较上周 ${deltaPct}%` : '与上周持平'
    const out = [
      `本周专注 ${fmtDuration(focusSec)}，${trend}，占全部记录时间的 ${safePct(focusSec, totalSec)}%。`,
      `累计完成 ${doneTasks} 项任务、${sessionCount} 次专注会话，总投入 ${fmtDuration(totalSec)}。`,
    ]
    if (byCategory[0]) out.push(`最大投入类别为「${byCategory[0].name}」（${fmtDuration(byCategory[0].sec)}，${byCategory[0].pct}%）。`)
    if (byProject[0]) out.push(`最大投入项目为「${byProject[0].name}」（${fmtDuration(byProject[0].sec)}）。`)
    out.push(`按每日 ${goalMin} 分钟目标计算，本周共达标 ${reachedDays} / 7 天。`)
    return out
  }, [totalSec, focusSec, deltaPct, doneTasks, sessionCount, byCategory, byProject, goalMin, reachedDays])

  const markdown = useMemo(
    () => buildWeeklyMarkdown({ rangeLabel, totalSec, focusSec, sessionCount, doneTasks, goalMin, reachedDays, byCategory, byProject, daily, insights }),
    [rangeLabel, totalSec, focusSec, sessionCount, doneTasks, goalMin, reachedDays, byCategory, byProject, daily, insights],
  )

  const handleExport = async (kind: ExportKind) => {
    if (exporting || totalSec <= 0) {
      if (totalSec <= 0) showToast('本周暂无数据可导出', { variant: 'warning' })
      return
    }
    setExporting(kind)
    try {
      await exportReport({
        kind,
        node: sheetRef.current,
        markdown,
        fileBase: `周报_${fmtDate(startMs, 'yyyyMMdd')}-${fmtDate(endMs, 'yyyyMMdd')}`,
      })
      showToast(`${kind.toUpperCase()} 周报已导出`, { variant: 'success' })
    } catch {
      showToast('导出失败，请重试', { variant: 'danger' })
    } finally {
      setExporting(null)
    }
  }

  return (
    <div>
      <div className="toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button className="icon-btn" onClick={() => setWeekOffset((n) => n - 1)} aria-label="上一周"><ChevronLeft size={16} /></button>
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>{rangeLabel}</span>
          <span className="badge">{weekBadge} · 第 {getISOWeek(weekStart)} 周</span>
          <button className="icon-btn" onClick={() => setWeekOffset((n) => n + 1)} aria-label="下一周"><ChevronRight size={16} /></button>
          {weekOffset !== 0 && <button className="chip" onClick={() => setWeekOffset(0)}>回到本周</button>}
        </div>
        <div className="toolbar-spacer" />
        <button className="btn ghost sm" disabled={totalSec <= 0} onClick={async () => {
          const ok = await copyTextToClipboard(markdown)
          showToast(ok ? '已复制 Markdown 到剪贴板' : '复制失败', { variant: ok ? 'success' : 'warning' })
        }}>
          <Copy size={13} />复制 MD
        </button>
        <button className="btn ghost sm" disabled={!!exporting} onClick={() => void handleExport('markdown')}>
          {exporting === 'markdown' ? <Loader2 size={13} className="spin" /> : <FileText size={13} />}Markdown
        </button>
        <button className="btn ghost sm" disabled={!!exporting} onClick={() => void handleExport('png')}>
          {exporting === 'png' ? <Loader2 size={13} className="spin" /> : <ImageIcon size={13} />}PNG
        </button>
        <button className="btn sm" disabled={!!exporting} onClick={() => void handleExport('pdf')}>
          {exporting === 'pdf' ? <Loader2 size={13} className="spin" /> : <FileType size={13} />}PDF
        </button>
      </div>

      <div className="report-sheet" ref={sheetRef}>
        <div className="report-sheet-head">
          <div>
            <div className="report-kicker">WEEKLY REPORT</div>
            <div className="report-title">时间周报</div>
            <div style={{ fontSize: 13, color: 'var(--text-faint)', marginTop: 4 }}>{rangeLabel} · {weekBadge}</div>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>TimeRecoder</div>
        </div>

        {totalSec <= 0 ? (
          <EmptyState icon={FileBarChart2} title="本周暂无数据" hint="完成专注或记录时间后，这里将自动汇总生成可视化周报" />
        ) : (
          <>
            <div className="kpi-grid" style={{ marginBottom: 0 }}>
              <div className="card kpi-card"><span className="kpi-label">总记录</span><span className="kpi-value">{fmtDurationShort(totalSec)}</span><span className="kpi-sub">{scoped.length} 条记录</span></div>
              <div className="card kpi-card"><span className="kpi-label">专注时长</span><span className="kpi-value accent">{fmtDurationShort(focusSec)}</span><span className="kpi-sub">占比 {safePct(focusSec, totalSec)}%</span></div>
              <div className="card kpi-card"><span className="kpi-label">专注会话</span><span className="kpi-value">{sessionCount} 次</span><span className="kpi-sub">达标 {reachedDays}/7 天</span></div>
              <div className="card kpi-card"><span className="kpi-label">完成任务</span><span className="kpi-value">{doneTasks} 项</span><span className="kpi-sub">本周收尾</span></div>
            </div>

            <div className="charts-grid" style={{ marginBottom: 0 }}>
              <div className="card chart-card">
                <div className="card-title">类别分布</div>
                <ResponsiveContainer width="100%" height={200} debounce={100}>
                  <PieChart>
                    <Pie data={byCategory} dataKey="sec" nameKey="name" innerRadius={50} outerRadius={78} paddingAngle={byCategory.length > 1 ? 3 : 0} cornerRadius={byCategory.length > 1 ? 4 : 0} stroke="none">
                      {byCategory.map((d) => <Cell key={d.key} fill={d.color} />)}
                    </Pie>
                    <Tooltip content={<ChartTooltip valueFormatter={(v) => fmtDuration(Number(v))} />} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="chart-legend">
                  {byCategory.map((d) => <span key={d.key}><i style={{ background: d.color }} />{d.name} {d.pct}%</span>)}
                </div>
              </div>

              <div className="card chart-card">
                <div className="card-title" style={{ marginBottom: 12 }}>项目分布</div>
                <div className="breakdown-list">
                  {byProject.slice(0, 6).map((p) => (
                    <div key={p.name}>
                      <div className="breakdown-head">
                        <span className="truncate" style={{ minWidth: 0 }}>{p.name}</span>
                        <span className="tabular" style={{ color: 'var(--text-faint)', whiteSpace: 'nowrap' }}>{fmtDurationShort(p.sec)} · {p.pct}%</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${p.pct}%`, background: p.color }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="card chart-card">
              <div className="card-title">每日专注</div>
              <div className="card-sub" style={{ marginBottom: 10 }}>虚线为每日目标 {goalMin} 分钟</div>
              <ResponsiveContainer width="100%" height={220} debounce={100}>
                <BarChart data={daily} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-soft)" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    cursor={{ fill: 'var(--surface-hover)', opacity: 0.45 }}
                    content={<ChartTooltip valueFormatter={(v) => `${v} 分钟`} />}
                  />
                  <ReferenceLine y={goalMin} stroke="var(--amber)" strokeDasharray="4 4" />
                  <Bar dataKey="min" name="专注" radius={[6, 6, 0, 0]} maxBarSize={40}>
                    {daily.map((d) => <Cell key={d.key} fill={d.reached ? 'var(--accent)' : 'var(--border-strong)'} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <div className="goal-strip">
                {daily.map((d) => (
                  <div key={d.key} className={`goal-day-box ${d.reached ? 'reached' : ''}`}>
                    <span style={{ color: 'var(--text-faint)' }}>{d.label}</span>
                    <strong className="tabular">{d.min}m</strong>
                  </div>
                ))}
              </div>
            </div>

            <div className="card card-pad">
              <div className="card-title" style={{ marginBottom: 10 }}><Sparkles size={15} style={{ color: 'var(--accent)' }} />本周洞察</div>
              <ul className="insight-list">
                {insights.map((t, i) => <li key={i}><Sparkles size={13} /><span>{t}</span></li>)}
              </ul>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
