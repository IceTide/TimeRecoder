import { useMemo } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { CalendarClock, Sparkles, Sun, TrendingDown, TrendingUp, Waves } from 'lucide-react'
import EmptyState from '../../components/EmptyState'
import ChartTooltip from '../../components/ChartTooltip'
import { useStore } from '../../store/useStore'
import { useUIStore } from '../../store/useUIStore'
import {
  buildEightWeekTrend, buildHourlyEfficiency, buildWeekdayEfficiency,
  calcDeltaPct, computeFocusQuality, generateInsights,
} from '../../domain/analytics'
import { fmtDuration, fmtDurationShort } from '../../domain/time'

export default function InsightsTab() {
  const entries = useStore((s) => s.entries)
  const sessions = useStore((s) => s.sessions)
  const navigate = useUIStore((s) => s.navigate)

  const quality = useMemo(() => computeFocusQuality(entries, sessions), [entries, sessions])
  const hourStats = useMemo(() => buildHourlyEfficiency(entries), [entries])
  const weekdayStats = useMemo(() => buildWeekdayEfficiency(entries), [entries])
  const eightWeeks = useMemo(() => buildEightWeekTrend(entries), [entries])

  const peakHours = useMemo(
    () => [...hourStats].sort((a, b) => b.sec - a.sec).filter((b) => b.sec > 0).slice(0, 3).map((b) => b.hour).sort((a, b) => a - b),
    [hourStats],
  )
  const bestWeekday = useMemo(() => {
    const top = [...weekdayStats].sort((a, b) => b.sec - a.sec)[0]
    return top && top.sec > 0 ? top.label : '暂无'
  }, [weekdayStats])

  const trendDelta = useMemo(() => {
    if (eightWeeks.length < 2) return 0
    return calcDeltaPct(eightWeeks[eightWeeks.length - 1].focusMin, eightWeeks[eightWeeks.length - 2].focusMin) ?? 0
  }, [eightWeeks])

  const suggestions = useMemo(
    () => generateInsights({ peakHours, bestWeekday, quality, trendDelta }),
    [peakHours, bestWeekday, quality, trendDelta],
  )

  if (quality.count < 3) {
    return (
      <div className="card card-pad">
        <EmptyState
          icon={Sparkles}
          title="样本数据还不够"
          hint="完成至少 3 次专注记录后，这里会分析你的黄金时段、专注质量分与可行动建议"
          actionLabel="去开始专注"
          onAction={() => navigate({ type: 'focus' })}
        />
      </div>
    )
  }

  const peakLabel = peakHours.map((h) => `${String(h).padStart(2, '0')}:00`).join('、') || '暂无'

  return (
    <div>
      <div className="kpi-grid">
        <div className="card kpi-card">
          <span className="kpi-label">专注质量分</span>
          <span className="kpi-value accent">{quality.score}<span style={{ fontSize: 15, fontWeight: 400 }}> / 100</span></span>
          <span className="kpi-sub">综合完成率、深度连续性与占比</span>
        </div>
        <div className="card kpi-card">
          <span className="kpi-label">平均单次专注</span>
          <span className="kpi-value">{Math.round(quality.avgSec / 60)}m</span>
          <span className="kpi-sub">最长单次 {Math.round(quality.longestSec / 60)} 分钟</span>
        </div>
        <div className="card kpi-card">
          <span className="kpi-label">完成率</span>
          <span className="kpi-value">{Math.round(quality.completionRate * 100)}%</span>
          <span className="kpi-sub">碎片率 {Math.round(quality.fragmentRate * 100)}%</span>
        </div>
        <div className="card kpi-card">
          <span className="kpi-label">本周趋势</span>
          <span className="kpi-value" style={{ color: trendDelta > 0 ? 'var(--green)' : trendDelta < 0 ? 'var(--amber)' : undefined }}>
            {trendDelta > 0 ? `+${trendDelta}%` : `${trendDelta}%`}
          </span>
          <span className="kpi-sub">对比上一周专注时长</span>
        </div>
      </div>

      <div className="charts-grid">
        <div className="card chart-card">
          <div className="card-title"><Sun size={15} style={{ color: 'var(--accent)' }} />黄金时段</div>
          <div className="card-sub" style={{ marginBottom: 14 }}>24 小时专注分布 · 峰值 {peakLabel}</div>
          <div className="hour-bars">
            {hourStats.map((b) => (
              <div className="hour-bar-col" key={b.hour} title={`${String(b.hour).padStart(2, '0')}:00 · ${fmtDuration(b.sec)}`}>
                <div className="hour-bar-track">
                  <div className={`hour-bar ${peakHours.includes(b.hour) ? 'peak' : ''}`} style={{ height: `${Math.max(4, b.ratio * 100)}%` }} />
                </div>
                <span className="hour-bar-label">{b.hour % 3 === 0 ? String(b.hour).padStart(2, '0') : ''}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card chart-card">
          <div className="card-title"><CalendarClock size={15} style={{ color: 'var(--accent)' }} />星期效率</div>
          <div className="card-sub" style={{ marginBottom: 14 }}>一周中最专注的一天：{bestWeekday}</div>
          <div className="rank-list">
            {weekdayStats.map((w) => (
              <div className="rank-row" key={w.label}>
                <span style={{ color: w.label === bestWeekday ? 'var(--accent)' : 'var(--text-sub)', fontWeight: w.label === bestWeekday ? 600 : 400 }}>
                  {w.label}
                </span>
                <div className="rank-track">
                  <div className="rank-fill" style={{ width: `${Math.max(2, w.ratio * 100)}%`, opacity: w.label === bestWeekday ? 1 : 0.6 }} />
                </div>
                <span className="tabular" style={{ textAlign: 'right', color: 'var(--text-faint)' }}>
                  {w.sec > 0 ? fmtDurationShort(w.sec) : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="charts-grid" style={{ marginBottom: 0 }}>
        <div className="card chart-card">
          <div className="card-title">
            {trendDelta >= 0 ? <TrendingUp size={15} style={{ color: 'var(--green)' }} /> : <TrendingDown size={15} style={{ color: 'var(--amber)' }} />}
            近 8 周专注趋势
          </div>
          <div className="card-sub" style={{ marginBottom: 10 }}>单位：分钟</div>
          <ResponsiveContainer width="100%" height={220} debounce={100}>
            <AreaChart data={eightWeeks} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="insightsAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.20} />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-soft)" />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: 'var(--text-faint)' }} axisLine={false} tickLine={false} />
              <Tooltip content={<ChartTooltip valueFormatter={(v) => `${v} 分钟`} />} />
              <Area type="monotone" dataKey="focusMin" name="专注" stroke="var(--accent)" fill="url(#insightsAreaGrad)" strokeWidth={2.2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div className="card chart-card">
          <div className="card-title"><Waves size={15} style={{ color: 'var(--accent)' }} />专注占比与建议</div>
          <div className="card-sub" style={{ marginBottom: 14 }}>
            深度专注占全部记录时间 {Math.round(quality.focusRatio * 100)}%
          </div>
          <ul className="insight-list">
            {suggestions.map((text, idx) => (
              <li key={idx}><Sparkles size={14} /><span>{text}</span></li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
