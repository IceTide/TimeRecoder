import { addDays, endOfDay, endOfWeek, startOfDay, startOfWeek } from 'date-fns'
import type { FocusSession, Project, Task, TimeCategory, TimeEntry } from '../types'
import { CATEGORY_LABEL, CATEGORY_LIST, fmtDate, fmtDuration, fmtCurrency } from './time'
import { formatFocusAppSummary } from './focusApps'
import { formatParallelTasksJoined, getLinkedTaskIds } from './focusTasks'

export type RangeKey = 'today' | 'week' | 'month' | 'lastMonth' | 'last30' | 'custom' | 'all'

export interface RangeBounds {
  from: number
  to: number
  prevFrom: number | null
  prevTo: number | null
  label: string
}

export interface CategorySlice {
  key: TimeCategory
  name: string
  sec: number
  min: number
  pct: number
  color: string
}

export interface ProjectSlice {
  id?: number
  name: string
  sec: number
  min: number
  pct: number
  color: string
  hourlyRate?: number
}

export interface TaskSlice {
  taskId?: number
  title: string
  sec: number
  min: number
  pct: number
  category: TimeCategory
  projectName?: string
}

export interface TrendPoint {
  key: string
  name: string
  sec: number
  min: number
  focusMin: number
}

export interface HeatmapDay {
  key: string
  date: Date
  sec: number
  level: number
}

export interface FocusQualityMetrics {
  count: number
  totalSec: number
  avgSec: number
  longestSec: number
  completionRate: number
  fragmentRate: number
  focusRatio: number
  totalDistractions: number
  score: number
}

export function sumDurationSec(list: TimeEntry[]): number {
  return list.reduce((total, e) => total + (Number.isFinite(e.durationSec) ? Math.max(0, e.durationSec) : 0), 0)
}

export function safePct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

export function calcDeltaPct(current: number, previous: number): number | null {
  if (!Number.isFinite(previous) || previous <= 0) return current > 0 ? null : 0
  return Math.round(((current - previous) / previous) * 100)
}

export function getRangeBounds(
  range: RangeKey,
  todayStart: number,
  customFrom?: number,
  customTo?: number,
): RangeBounds {
  const base = new Date(todayStart)
  const todayEnd = endOfDay(base).getTime()

  if (range === 'all') {
    return { from: 0, to: todayEnd, prevFrom: null, prevTo: null, label: '全部时间' }
  }
  if (range === 'today') {
    const prevFrom = addDays(base, -1).getTime()
    return { from: todayStart, to: todayEnd, prevFrom, prevTo: todayStart - 1, label: '今日' }
  }
  if (range === 'week') {
    const from = startOfWeek(base, { weekStartsOn: 1 }).getTime()
    const to = endOfWeek(base, { weekStartsOn: 1 }).getTime()
    const span = to - from + 1
    return {
      from,
      to,
      prevFrom: from - span,
      prevTo: from - 1,
      label: `${fmtDate(from, 'M月d日')} — ${fmtDate(to, 'M月d日')}`,
    }
  }
  if (range === 'last30') {
    const from = addDays(base, -29).getTime()
    const span = todayEnd - from + 1
    return {
      from,
      to: todayEnd,
      prevFrom: from - span,
      prevTo: from - 1,
      label: `近 30 天（${fmtDate(from, 'M月d日')} — ${fmtDate(todayEnd, 'M月d日')}）`,
    }
  }
  if (range === 'month') {
    const from = new Date(base.getFullYear(), base.getMonth(), 1).getTime()
    const prevFrom = new Date(base.getFullYear(), base.getMonth() - 1, 1).getTime()
    return { from, to: todayEnd, prevFrom, prevTo: from - 1, label: fmtDate(from, 'yyyy年M月') }
  }
  if (range === 'lastMonth') {
    const from = new Date(base.getFullYear(), base.getMonth() - 1, 1).getTime()
    const to = new Date(base.getFullYear(), base.getMonth(), 1).getTime() - 1
    const prevFrom = new Date(base.getFullYear(), base.getMonth() - 2, 1).getTime()
    return { from, to, prevFrom, prevTo: from - 1, label: fmtDate(from, 'yyyy年M月') }
  }
  // custom
  const from = startOfDay(customFrom ?? addDays(base, -6).getTime()).getTime()
  const to = endOfDay(customTo ?? todayStart).getTime()
  const safeFrom = Math.min(from, to)
  const safeTo = Math.max(from, to)
  const span = safeTo - safeFrom + 1
  return {
    from: safeFrom,
    to: safeTo,
    prevFrom: safeFrom - span,
    prevTo: safeFrom - 1,
    label: `${fmtDate(safeFrom, 'yyyy/M/d')} — ${fmtDate(safeTo, 'yyyy/M/d')}`,
  }
}

export function filterEntriesInRange(entries: TimeEntry[], from: number, to: number): TimeEntry[] {
  return entries.filter((e) => Number.isFinite(e.startAt) && e.startAt >= from && e.startAt <= to)
}

export const DEFAULT_CATEGORY_HEX: Record<TimeCategory, string> = {
  focus: '#3F6FA2',
  meeting: '#4A8796',
  admin: '#808086',
  learning: '#3A7D54',
  other: '#A67534',
}

export function aggregateByCategory(
  entries: TimeEntry[],
  palette: Record<TimeCategory, string> = DEFAULT_CATEGORY_HEX,
): CategorySlice[] {
  const total = sumDurationSec(entries)
  return CATEGORY_LIST
    .map((c) => {
      const sec = sumDurationSec(entries.filter((e) => e.category === c))
      return {
        key: c,
        name: CATEGORY_LABEL[c],
        sec,
        min: Math.round(sec / 60),
        pct: safePct(sec, total),
        color: palette[c],
      }
    })
    .filter((d) => d.sec > 0)
    .sort((a, b) => b.sec - a.sec)
}

export function aggregateByProject(entries: TimeEntry[], projects: Project[]): ProjectSlice[] {
  const total = sumDurationSec(entries)
  const map = new Map<string, ProjectSlice>()
  for (const p of projects) {
    if (p.id === undefined) continue
    map.set(String(p.id), {
      id: p.id,
      name: p.name,
      sec: 0,
      min: 0,
      pct: 0,
      color: p.color,
      hourlyRate: p.hourlyRate,
    })
  }
  const untagged: ProjectSlice = { name: '未分类', sec: 0, min: 0, pct: 0, color: '#8E8E93' }

  for (const e of entries) {
    const sec = Number.isFinite(e.durationSec) ? Math.max(0, e.durationSec) : 0
    if (sec <= 0) continue
    const bucket = e.projectId !== undefined ? map.get(String(e.projectId)) : undefined
    if (bucket) bucket.sec += sec
    else untagged.sec += sec
  }

  const result = Array.from(map.values()).concat(untagged)
    .filter((d) => d.sec > 0)
    .map((d) => ({ ...d, min: Math.round(d.sec / 60), pct: safePct(d.sec, total) }))
    .sort((a, b) => b.sec - a.sec)
  return result
}

export function aggregateByTask(
  entries: TimeEntry[],
  tasks: Task[],
  projects: Project[] = [],
): TaskSlice[] {
  const total = sumDurationSec(entries)
  const taskMap = new Map(tasks.filter((t) => t.id !== undefined).map((t) => [t.id!, t]))
  const projMap = new Map(projects.filter((p) => p.id !== undefined).map((p) => [p.id!, p]))
  const buckets = new Map<string, { taskId?: number; sec: number; category: TimeCategory; projectName?: string }>()

  for (const e of entries) {
    const sec = Number.isFinite(e.durationSec) ? Math.max(0, e.durationSec) : 0
    if (sec <= 0) continue
    const linkedIds = getLinkedTaskIds(e)
    const linkedTasks = linkedIds
      .map((tid) => taskMap.get(tid))
      .filter((t): t is Task => Boolean(t))

    if (linkedTasks.length > 0) {
      for (const task of linkedTasks) {
        const key = `task:${task.id ?? task.title}`
        const projName = (task.projectId !== undefined ? projMap.get(task.projectId)?.name : undefined)
          ?? (e.projectId !== undefined ? projMap.get(e.projectId)?.name : undefined)
        const cur = buckets.get(key) ?? {
          taskId: task.id,
          sec: 0,
          category: e.category,
          projectName: projName,
        }
        cur.sec += sec
        buckets.set(key, cur)
      }
      continue
    }

    const title = e.note?.trim() || CATEGORY_LABEL[e.category]
    const projName = e.projectId !== undefined ? projMap.get(e.projectId)?.name : undefined
    const key = `label:${title}`
    const cur = buckets.get(key) ?? { taskId: undefined, sec: 0, category: e.category, projectName: projName }
    cur.sec += sec
    buckets.set(key, cur)
  }

  return Array.from(buckets.entries())
    .map(([key, v]) => {
      const title = v.taskId !== undefined
        ? (taskMap.get(v.taskId)?.title ?? key.replace(/^task:/, ''))
        : key.replace(/^label:/, '')
      return {
        taskId: v.taskId,
        title,
        sec: v.sec,
        min: Math.round(v.sec / 60),
        pct: safePct(v.sec, total),
        category: v.category,
        projectName: v.projectName,
      }
    })
    .sort((a, b) => b.sec - a.sec)
}

export function buildTrendSeries(
  entries: TimeEntry[],
  mode: 'hourly' | 'daily',
): TrendPoint[] {
  const buckets = new Map<string, { name: string; sec: number; focusSec: number }>()
  for (const e of entries) {
    const sec = Number.isFinite(e.durationSec) ? Math.max(0, e.durationSec) : 0
    if (sec <= 0) continue
    const key = mode === 'hourly'
      ? String(new Date(e.startAt).getHours()).padStart(2, '0')
      : fmtDate(e.startAt, 'yyyy-MM-dd')
    const name = mode === 'hourly' ? `${key}:00` : fmtDate(e.startAt, 'M/d')
    const cur = buckets.get(key) ?? { name, sec: 0, focusSec: 0 }
    cur.sec += sec
    if (e.category === 'focus') cur.focusSec += sec
    buckets.set(key, cur)
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, v]) => ({
      key,
      name: v.name,
      sec: v.sec,
      min: Math.round(v.sec / 60),
      focusMin: Math.round(v.focusSec / 60),
    }))
}

export function buildHeatmap(entries: TimeEntry[], weeks = 12, now = Date.now()): HeatmapDay[][] {
  const focusByDay = new Map<string, number>()
  for (const e of entries) {
    if (e.category !== 'focus' || !Number.isFinite(e.durationSec) || e.durationSec <= 0) continue
    const k = fmtDate(e.startAt, 'yyyy-MM-dd')
    focusByDay.set(k, (focusByDay.get(k) || 0) + e.durationSec)
  }

  const today = startOfDay(now)
  const total = 7 * weeks
  const start = addDays(today, -(total - 1))
  const days: HeatmapDay[] = []
  for (let i = 0; i < total; i++) {
    const d = addDays(start, i)
    const key = fmtDate(d.getTime(), 'yyyy-MM-dd')
    const sec = focusByDay.get(key) || 0
    const min = sec / 60
    const level = min <= 0 ? 0 : min < 25 ? 1 : min < 50 ? 2 : min < 90 ? 3 : 4
    days.push({ key, date: d, sec, level })
  }

  const lead = (days[0].date.getDay() + 6) % 7
  for (let i = 0; i < lead; i++) {
    days.unshift({ key: `pad-${i}`, date: addDays(days[0].date, -1), sec: -1, level: -1 })
  }

  const grid: HeatmapDay[][] = []
  for (let i = 0; i < days.length; i += 7) grid.push(days.slice(i, i + 7))
  return grid
}

export function buildHourlyEfficiency(entries: TimeEntry[]) {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, sec: 0, count: 0 }))
  for (const e of entries) {
    if (e.category !== 'focus' || !Number.isFinite(e.durationSec) || e.durationSec <= 0) continue
    const h = new Date(e.startAt).getHours()
    buckets[h].sec += e.durationSec
    buckets[h].count += 1
  }
  const max = Math.max(1, ...buckets.map((b) => b.sec))
  return buckets.map((b) => ({ ...b, ratio: b.sec / max }))
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

export function buildWeekdayEfficiency(entries: TimeEntry[]) {
  const buckets = WEEKDAY_LABELS.map((label, index) => ({ label, index, sec: 0, count: 0 }))
  for (const e of entries) {
    if (e.category !== 'focus' || !Number.isFinite(e.durationSec) || e.durationSec <= 0) continue
    const idx = (new Date(e.startAt).getDay() + 6) % 7
    buckets[idx].sec += e.durationSec
    buckets[idx].count += 1
  }
  const max = Math.max(1, ...buckets.map((b) => b.sec))
  return buckets.map((b) => ({ ...b, ratio: b.sec / max }))
}

export function buildEightWeekTrend(entries: TimeEntry[], now = Date.now()) {
  const thisMonday = startOfWeek(now, { weekStartsOn: 1 }).getTime()
  const focusEntries = entries.filter((e) => e.category === 'focus' && Number.isFinite(e.durationSec) && e.durationSec > 0)
  const weeks: { name: string; focusMin: number; ms: number }[] = []
  for (let i = 7; i >= 0; i--) {
    const start = thisMonday - i * 7 * 86400_000
    const end = start + 7 * 86400_000
    const sec = sumDurationSec(focusEntries.filter((e) => e.startAt >= start && e.startAt < end))
    weeks.push({ name: fmtDate(start, 'M/d'), focusMin: Math.round(sec / 60), ms: start })
  }
  return weeks
}

export function computeFocusQuality(entries: TimeEntry[], sessions: FocusSession[]): FocusQualityMetrics {
  const focusEntries = entries.filter((e) => e.category === 'focus' && Number.isFinite(e.durationSec) && e.durationSec > 0)
  const totalAll = sumDurationSec(entries)
  const totalSec = sumDurationSec(focusEntries)
  const count = focusEntries.length
  const avgSec = count ? totalSec / count : 0
  const longestSec = focusEntries.reduce((m, e) => Math.max(m, e.durationSec), 0)
  const completedCount = sessions.filter((s) => s.status === 'completed').length
  const completionRate = sessions.length ? completedCount / sessions.length : 0
  const shortCount = focusEntries.filter((e) => e.durationSec < 15 * 60).length
  const fragmentRate = count ? shortCount / count : 0
  const focusRatio = totalAll > 0 ? totalSec / totalAll : 0
  const totalDistractions = sessions.reduce((s, x) => s + (x.distractionCount ?? 0), 0)

  // 综合专注质量分（0-100）：完成率 35 + 深度连续性 35 + 专注占比 30
  const rawScore = count === 0
    ? 0
    : completionRate * 35 + (1 - fragmentRate) * 35 + Math.min(1, focusRatio / 0.65) * 30
  const score = Math.round(Math.max(0, Math.min(100, rawScore)))

  return {
    count,
    totalSec,
    avgSec,
    longestSec,
    completionRate,
    fragmentRate,
    focusRatio,
    totalDistractions,
    score,
  }
}

export function generateInsights(params: {
  peakHours: number[]
  bestWeekday: string
  quality: FocusQualityMetrics
  trendDelta: number
}): string[] {
  const { peakHours, bestWeekday, quality, trendDelta } = params
  const out: string[] = []
  if (peakHours.length) {
    const label = peakHours.map((h) => `${String(h).padStart(2, '0')}:00`).join('、')
    out.push(`你的高效时段集中在 ${label}，建议把最需要深度思考的工作安排在这些窗口。`)
  }
  if (bestWeekday && bestWeekday !== '暂无') {
    out.push(`${bestWeekday}是你专注投入最稳定的一天，可以把本周关键里程碑前置到这一天。`)
  }
  if (quality.fragmentRate > 0.4) {
    out.push(`有 ${Math.round(quality.fragmentRate * 100)}% 的专注不足 15 分钟，尝试开启专注守护并拉长单次时间块。`)
  } else if (quality.fragmentRate < 0.15 && quality.count > 0) {
    out.push('你的专注连续性非常出色，短时中断很少，继续保持这个节奏。')
  }
  if (quality.focusRatio < 0.3 && quality.totalSec > 0) {
    out.push(`专注只占全部记录时间的 ${Math.round(quality.focusRatio * 100)}%，留意会议与杂事是否挤压了深度工作。`)
  }
  if (quality.totalDistractions > 0) {
    out.push(`专注守护累计捕捉到 ${quality.totalDistractions} 次潜在干扰，试着在开始前关闭相关标签页。`)
  }
  if (trendDelta > 10) {
    out.push(`本周专注比上周提升 ${trendDelta}%，势头很稳。`)
  } else if (trendDelta < -10) {
    out.push(`本周专注比上周下降 ${Math.abs(trendDelta)}%，不妨复盘一下时间被什么占用。`)
  }
  if (!out.length) {
    out.push('继续保持记录，积累更多样本后会生成更有针对性的节奏建议。')
  }
  return out
}

export function buildWeeklyMarkdown(params: {
  rangeLabel: string
  totalSec: number
  focusSec: number
  sessionCount: number
  doneTasks: number
  goalMin: number
  reachedDays: number
  byCategory: CategorySlice[]
  byProject: ProjectSlice[]
  daily: { key: string; label: string; sec: number; reached: boolean }[]
  insights: string[]
}): string {
  const { rangeLabel, totalSec, focusSec, sessionCount, doneTasks, goalMin, reachedDays, byCategory, byProject, daily, insights } = params
  const lines = [
    `# 时间周报 · ${rangeLabel}`,
    '',
    `> 生成时间：${fmtDate(Date.now(), 'yyyy-MM-dd HH:mm')} · TimeRecoder`,
    '',
    '## 一、本周概览',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    `| 总记录时长 | ${fmtDuration(totalSec)} |`,
    `| 专注时长 | ${fmtDuration(focusSec)}（占比 ${safePct(focusSec, totalSec)}%） |`,
    `| 专注会话数 | ${sessionCount} 次 |`,
    `| 完成任务数 | ${doneTasks} 项 |`,
    `| 每日专注目标 | ${goalMin} 分钟 / 天 |`,
    `| 达标天数 | ${reachedDays} / 7 天 |`,
    '',
    '## 二、类别分布',
    '',
  ]
  if (byCategory.length) {
    lines.push('| 类别 | 时长 | 占比 |', '| --- | --- | --- |')
    byCategory.forEach((d) => lines.push(`| ${d.name} | ${fmtDuration(d.sec)} | ${d.pct}% |`))
  } else {
    lines.push('本周暂无类别数据。')
  }
  lines.push('', '## 三、项目分布', '')
  if (byProject.length) {
    lines.push('| 项目 | 时长 | 占比 |', '| --- | --- | --- |')
    byProject.forEach((d) => lines.push(`| ${d.name} | ${fmtDuration(d.sec)} | ${d.pct}% |`))
  } else {
    lines.push('本周暂无项目数据。')
  }
  lines.push('', '## 四、每日专注', '', '| 日期 | 星期 | 专注时长 | 目标达成 |', '| --- | --- | --- | --- |')
  daily.forEach((d) => lines.push(`| ${d.key} | ${d.label} | ${fmtDuration(d.sec)} | ${d.reached ? '✓ 达标' : '未达标'} |`))
  lines.push('', '## 五、洞察摘要', '')
  insights.forEach((t) => lines.push(`- ${t}`))
  lines.push('')
  return lines.join('\n')
}

export function buildClientMarkdown(params: {
  subject: string
  rangeLabel: string
  totalSec: number
  focusSec: number
  hourlyRate?: number
  currencySymbol?: string
  byTask: TaskSlice[]
  byCategory: CategorySlice[]
  byDay: TrendPoint[]
  notes: string[]
}): string {
  const { subject, rangeLabel, totalSec, focusSec, hourlyRate, currencySymbol = '¥', byTask, byCategory, byDay, notes } = params
  const billable = hourlyRate && hourlyRate > 0 ? (totalSec / 3600) * hourlyRate : null

  const lines = [
    `# ${subject} · 工时报告`,
    '',
    `> 报告期间：${rangeLabel} · 生成时间：${fmtDate(Date.now(), 'yyyy-MM-dd HH:mm')} · TimeRecoder`,
    '',
    '## 一、概览',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    `| 报告对象 | ${subject} |`,
    `| 报告期间 | ${rangeLabel} |`,
    `| 总投入时长 | ${fmtDuration(totalSec)} |`,
    `| 专注时长 | ${fmtDuration(focusSec)}（占比 ${safePct(focusSec, totalSec)}%） |`,
    `| 涉及工作项 | ${byTask.length} 项 |`,
  ]
  if (billable !== null && hourlyRate) {
    lines.push(`| 小时费率 | ${fmtCurrency(hourlyRate, currencySymbol)} / 小时 |`)
    lines.push(`| 预计费用 | ${fmtCurrency(billable, currencySymbol)} |`)
  }
  lines.push('', '## 二、工作项明细', '')
  if (byTask.length) {
    lines.push('| 工作项 | 类别 | 时长 | 占比 |', '| --- | --- | --- | --- |')
    byTask.forEach((t) =>
      lines.push(`| ${t.title.replace(/\|/g, '\\|')} | ${CATEGORY_LABEL[t.category]} | ${fmtDuration(t.sec)} | ${t.pct}% |`),
    )
  } else {
    lines.push('所选范围内暂无工作记录。')
  }
  lines.push('', '## 三、类别分布', '')
  if (byCategory.length) {
    lines.push('| 类别 | 时长 | 占比 |', '| --- | --- | --- |')
    byCategory.forEach((c) => lines.push(`| ${c.name} | ${fmtDuration(c.sec)} | ${c.pct}% |`))
  } else {
    lines.push('暂无类别数据。')
  }
  lines.push('', '## 四、每日投入', '')
  if (byDay.length) {
    lines.push('| 日期 | 投入时长 |', '| --- | --- |')
    byDay.forEach((d) => lines.push(`| ${d.name} | ${d.min} 分钟 |`))
  } else {
    lines.push('暂无每日数据。')
  }
  if (notes.length) {
    lines.push('', '## 五、备注摘要', '')
    notes.forEach((n) => lines.push(`- ${n}`))
  }
  lines.push('')
  return lines.join('\n')
}

function escapeCsvCell(value: string | number): string {
  const str = String(value)
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export function entriesToCsv(entries: TimeEntry[], projects: Project[], tasks: Task[]): string {
  const projMap = new Map(projects.filter((p) => p.id !== undefined).map((p) => [p.id!, p.name]))
  const header = ['开始时间', '结束时间', '时长(分钟)', '类别', '项目', '任务', '来源', '应用明细', '备注']
  const rows = entries
    .slice()
    .sort((a, b) => b.startAt - a.startAt)
    .map((e) => [
      fmtDate(e.startAt, 'yyyy-MM-dd HH:mm:ss'),
      fmtDate(e.endAt, 'yyyy-MM-dd HH:mm:ss'),
      (Math.max(0, e.durationSec) / 60).toFixed(1),
      CATEGORY_LABEL[e.category],
      e.projectId !== undefined ? (projMap.get(e.projectId) ?? '') : '',
      formatParallelTasksJoined(tasks, getLinkedTaskIds(e)),
      e.source === 'focus' ? '专注' : e.source === 'manual' ? '手动' : '自动',
      e.appBreakdown?.length ? formatFocusAppSummary(e.appBreakdown, 8) : (e.sourceApp ?? ''),
      e.note ?? '',
    ])
  return [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')
}
