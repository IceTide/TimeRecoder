import { format, isToday, isYesterday, isTomorrow, startOfDay, endOfDay } from 'date-fns'
import { zhCN } from 'date-fns/locale'
import type { Priority, TaskStatus, TimeCategory } from '../types'

export function fmtDate(ts: number, pattern = 'yyyy-MM-dd'): string {
  return format(ts, pattern, { locale: zhCN })
}

export function fmtTime(ts: number): string {
  return format(ts, 'HH:mm')
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return m > 0 ? `${h}小时${m}分` : `${h}小时`
  if (m > 0) return `${m}分${s % 60 > 0 ? `${s % 60}秒` : ''}`
  return `${s}秒`
}

export function fmtDurationShort(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`
  if (m > 0) return `${m}m`
  return `${s}s`
}

export function splitDurationParts(sec: number): { hours: number; minutes: number; seconds: number } {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const hours = Math.floor(s / 3600)
  const minutes = Math.floor((s % 3600) / 60)
  const seconds = s % 60
  return { hours, minutes, seconds }
}

export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}

export function fmtFriendlyDay(ts: number): string {
  if (isToday(ts)) return '今天'
  if (isYesterday(ts)) return '昨天'
  if (isTomorrow(ts)) return '明天'
  return format(ts, 'M月d日', { locale: zhCN })
}

export function fmtCurrency(amount: number, symbol = '¥'): string {
  const safe = Number.isFinite(amount) ? amount : 0
  return `${symbol}${safe.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}

export function dayRange(ts: number): { start: number; end: number } {
  return { start: startOfDay(ts).getTime(), end: endOfDay(ts).getTime() }
}

export const CATEGORY_LABEL: Record<TimeCategory, string> = {
  focus: '专注',
  meeting: '会议',
  admin: '事务',
  learning: '学习',
  other: '其他',
}

export const CATEGORY_COLOR: Record<TimeCategory, string> = {
  focus: 'var(--cat-focus)',
  meeting: 'var(--cat-meeting)',
  admin: 'var(--cat-admin)',
  learning: 'var(--cat-learning)',
  other: 'var(--cat-other)',
}

export const CATEGORY_LIST: TimeCategory[] = ['focus', 'meeting', 'admin', 'learning', 'other']

export const PRIORITY_LABEL: Record<Priority, string> = {
  low: '低',
  medium: '中',
  high: '高',
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '待办',
  doing: '进行中',
  done: '已完成',
}
