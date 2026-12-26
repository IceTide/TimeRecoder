import type { Task, TimeCategory, TimeEntry } from '../types'
import { CATEGORY_LABEL, fmtDuration, fmtTime } from './time'
import { formatFocusAppSummary } from './focusApps'
import { formatParallelTasksJoined, getLinkedTaskIds } from './focusTasks'

export const DEFAULT_LOG_TEMPLATE = `## 时间投入

- 总记录：{{total}}
- 专注：{{focus}}（{{sessions}} 次）
- 完成的任务：{{doneTasks}}

{{categories}}

## 时间明细

{{timeline}}

## 备注

{{notes}}
`

export const DEFAULT_WRITE_TIME = '21:00'

export const LOG_PLACEHOLDERS = [
  { key: '{{date}}', desc: '日期 YYYY-MM-DD' },
  { key: '{{weekday}}', desc: '星期' },
  { key: '{{total}}', desc: '总记录时长' },
  { key: '{{focus}}', desc: '专注时长' },
  { key: '{{sessions}}', desc: '完成专注次数' },
  { key: '{{doneTasks}}', desc: '完成任务数' },
  { key: '{{categories}}', desc: '类别分布列表' },
  { key: '{{timeline}}', desc: '时间记录明细' },
  { key: '{{notes}}', desc: '记录备注列表' },
] as const

const CATS: TimeCategory[] = ['focus', 'meeting', 'admin', 'learning', 'other']
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

function sumSec(list: TimeEntry[]): number {
  return list.reduce((s, e) => s + (Number.isFinite(e.durationSec) ? Math.max(0, e.durationSec) : 0), 0)
}

export function cleanEntries(list: TimeEntry[]): TimeEntry[] {
  return list.filter((e) => Number.isFinite(e.durationSec) && e.durationSec > 0)
}

export function dailyNoteFileName(at: number = Date.now()): string {
  const d = new Date(at)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}.md`
}

export function isValidWriteTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

export interface LogContext {
  dayEntries: TimeEntry[]
  sessions: number
  tasks: Task[]
  template?: string
  at?: number
}

export function renderDailyLog(ctx: LogContext): string {
  const at = ctx.at ?? Date.now()
  const d = new Date(at)
  const entries = cleanEntries(ctx.dayEntries)
  const totalSec = sumSec(entries)
  const focusSec = sumSec(entries.filter((e) => e.category === 'focus'))
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

  const catLines = CATS
    .map((c) => ({ c, sec: sumSec(entries.filter((e) => e.category === c)) }))
    .filter((x) => x.sec > 0)
    .map((x) => `- ${CATEGORY_LABEL[x.c]}：${fmtDuration(x.sec)}`)
  const categories = catLines.length ? catLines.join('\n') : '- 暂无记录'

  const timeline = entries
    .slice()
    .sort((a, b) => a.startAt - b.startAt)
    .map((e) => {
      const joinedTitles = formatParallelTasksJoined(ctx.tasks, getLinkedTaskIds(e))
      const name = joinedTitles || e.note || CATEGORY_LABEL[e.category]
      const apps = e.appBreakdown?.length ? ` · 应用：${formatFocusAppSummary(e.appBreakdown, 3)}` : ''
      return `- ${fmtTime(e.startAt)}–${fmtTime(e.endAt)}　${name}（${fmtDuration(e.durationSec)}）${apps}`
    })
    .join('\n') || '- 暂无记录'

  const notes = entries
    .map((e) => e.note?.trim())
    .filter((n): n is string => !!n)
    .filter((n, i, arr) => arr.indexOf(n) === i)
    .map((n) => `- ${n}`)
    .join('\n') || '- 无'

  const dayStart = new Date(d); dayStart.setHours(0, 0, 0, 0)
  const dayEnd = new Date(d); dayEnd.setHours(23, 59, 59, 999)
  const doneCount = ctx.tasks.filter((t) => {
    if (!t.completedAt) return false
    return t.completedAt >= dayStart.getTime() && t.completedAt <= dayEnd.getTime()
  }).length

  const values: Record<string, string> = {
    '{{date}}': date,
    '{{weekday}}': WEEKDAYS[d.getDay()],
    '{{total}}': fmtDuration(totalSec),
    '{{focus}}': fmtDuration(focusSec),
    '{{sessions}}': String(ctx.sessions),
    '{{doneTasks}}': String(doneCount),
    '{{categories}}': categories,
    '{{timeline}}': timeline,
    '{{notes}}': notes,
  }

  const template = (ctx.template || DEFAULT_LOG_TEMPLATE).trim()
  const rendered = template.replace(/\{\{(\w+)\}\}/g, (match) => values[match] ?? match)
  return `${rendered.trim()}\n`
}

export function hasAnyData(dayEntries: TimeEntry[], sessions: number, tasks: Task[], at: number = Date.now()): boolean {
  if (Number.isFinite(sessions) && sessions > 0) return true
  if (cleanEntries(dayEntries).length > 0) return true
  const d = new Date(at)
  const dayStart = new Date(d); dayStart.setHours(0, 0, 0, 0)
  const dayEnd = new Date(d); dayEnd.setHours(23, 59, 59, 999)
  return tasks.some((t) => t.completedAt && t.completedAt >= dayStart.getTime() && t.completedAt <= dayEnd.getTime())
}
