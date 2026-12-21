import type { ClassifyRule, TimeCategory } from '../types'

export const CORRECTIONS_MAX = 500
export const MIN_CORRECTIONS_FOR_SUGGESTION = 2

export interface ClassifyCorrection {
  app: string
  title: string
  fromCategory: TimeCategory
  toCategory: TimeCategory
  at: number
}

export interface CorrectionInput {
  sourceApp?: string
  sourceTitle?: string
  note?: string
  fromCategory: TimeCategory
  toCategory: TimeCategory
  at?: number
}

export interface LearnedRule {
  keyword: string
  scope: 'app' | 'title' | 'both'
  category: TimeCategory
  hits: number
  confidence: number
  sampleTitle: string
}

const VALID_CATEGORIES: readonly TimeCategory[] = ['focus', 'meeting', 'admin', 'learning', 'other']

const STOP_WORDS = new Set<string>([
  'chrome', 'msedge', 'edge', 'firefox', 'safari', 'browser', 'google', 'microsoft',
  'windows', 'electron', 'the', 'and', 'for', 'with', 'from', 'this', 'that',
  'you', 'your', 'new', 'tab', 'page', 'file', 'com', 'www', 'http', 'https',
  '打开', '使用', '窗口', '页面', '浏览器', '文件', '设计稿', '工作', '项目',
  '标题', '新建', '搜索', '设置', '关闭', '一个', '我的', '时间',
])

export function isTimeCategory(value: unknown): value is TimeCategory {
  return typeof value === 'string' && (VALID_CATEGORIES as readonly string[]).includes(value)
}

export function sanitizeCorrections(value: unknown): ClassifyCorrection[] {
  if (!Array.isArray(value)) return []
  const result: ClassifyCorrection[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const app = typeof row.app === 'string' ? row.app.trim().slice(0, 200) : ''
    const title = typeof row.title === 'string' ? row.title.trim().slice(0, 200) : ''
    const { fromCategory, toCategory } = row
    if (!app && !title) continue
    if (!isTimeCategory(fromCategory) || !isTimeCategory(toCategory)) continue
    if (fromCategory === toCategory) continue
    const at = typeof row.at === 'number' && Number.isFinite(row.at) ? row.at : 0
    result.push({ app, title, fromCategory, toCategory, at })
  }
  return result.slice(-CORRECTIONS_MAX)
}

export function sanitizeDismissedKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const keys = value.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
  return Array.from(new Set(keys.map((k) => k.trim()))).slice(-CORRECTIONS_MAX * 2)
}

export function learnedRuleKey(keyword: string, scope: ClassifyRule['scope']): string {
  return `${scope ?? 'both'}|${keyword.trim().toLowerCase()}`
}

function normalizeApp(app: string): string {
  return app.trim().toLowerCase().replace(/\.(exe|app|bin)$/i, '').replace(/[._-]+$/, '')
}

interface Token {
  value: string
  index: number
}

export function extractKeyword(app: string, title: string): { keyword: string; scope: 'app' | 'title' } | null {
  const appKey = normalizeApp(app)
  const tokens: Token[] = []

  const latin = /[a-z][a-z0-9+#._-]{2,}/gi
  for (const matched of title.matchAll(latin)) {
    tokens.push({ value: matched[0].toLowerCase().replace(/[._-]+$/, ''), index: matched.index ?? 0 })
  }
  const cjk = /[\u4e00-\u9fff]{2,}/g
  for (const matched of title.matchAll(cjk)) {
    tokens.push({ value: matched[0], index: matched.index ?? 0 })
  }

  const candidates = tokens.filter((token) => {
    const value = token.value
    if (!value || STOP_WORDS.has(value)) return false
    if (!/[\u4e00-\u9fff]/.test(value) && value.length < 3) return false
    if (appKey && (value === appKey || appKey.includes(value))) return false
    return true
  })

  candidates.sort((a, b) => b.value.length - a.value.length || a.index - b.index)
  if (candidates.length) {
    return { keyword: candidates[0].value.slice(0, 40), scope: 'title' }
  }

  const cjkApp = /[\u4e00-\u9fff]/.test(appKey)
  if (appKey && appKey.length >= (cjkApp ? 2 : 3) && !STOP_WORDS.has(appKey)) {
    return { keyword: appKey.slice(0, 40), scope: 'app' }
  }
  return null
}

interface Bucket {
  keyword: string
  scope: 'app' | 'title' | 'both'
  total: number
  categories: Map<TimeCategory, number>
  latestAt: Map<TimeCategory, number>
  samples: Map<TimeCategory, string>
}

export function learnRules(
  value: unknown,
  minHits: number = MIN_CORRECTIONS_FOR_SUGGESTION,
): LearnedRule[] {
  const corrections = sanitizeCorrections(value)
  const buckets = new Map<string, Bucket>()

  for (const correction of corrections) {
    const extracted = extractKeyword(correction.app, correction.title)
    if (!extracted) continue
    const key = learnedRuleKey(extracted.keyword, extracted.scope)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = {
        keyword: extracted.keyword,
        scope: extracted.scope,
        total: 0,
        categories: new Map<TimeCategory, number>(),
        latestAt: new Map<TimeCategory, number>(),
        samples: new Map<TimeCategory, string>(),
      }
      buckets.set(key, bucket)
    }
    bucket.total += 1
    bucket.categories.set(correction.toCategory, (bucket.categories.get(correction.toCategory) ?? 0) + 1)

    const previousAt = bucket.latestAt.get(correction.toCategory) ?? -1
    if (correction.at >= previousAt) {
      bucket.latestAt.set(correction.toCategory, correction.at)
      bucket.samples.set(correction.toCategory, correction.title || correction.app)
    }
  }

  const threshold = Number.isFinite(minHits) ? Math.max(1, Math.floor(minHits)) : MIN_CORRECTIONS_FOR_SUGGESTION
  const result: LearnedRule[] = []

  buckets.forEach((bucket) => {
    let winner: TimeCategory | null = null
    bucket.categories.forEach((count, category) => {
      if (winner === null) {
        winner = category
        return
      }
      const winnerCount = bucket.categories.get(winner) ?? 0
      const winnerAt = bucket.latestAt.get(winner) ?? -1
      const candidateAt = bucket.latestAt.get(category) ?? -1
      if (count > winnerCount || (count === winnerCount && candidateAt > winnerAt)) {
        winner = category
      }
    })
    if (winner === null) return

    const hits = bucket.categories.get(winner) ?? 0
    if (hits < threshold) return
    const purity = bucket.total > 0 ? hits / bucket.total : 0
    const volume = Math.min(1, hits / 4)
    const confidence = Math.round(Math.min(1, purity * (0.6 + 0.4 * volume)) * 100) / 100

    result.push({
      keyword: bucket.keyword,
      scope: bucket.scope,
      category: winner,
      hits,
      confidence,
      sampleTitle: (bucket.samples.get(winner) ?? '').slice(0, 120),
    })
  })

  return result.sort(
    (a, b) => b.confidence - a.confidence || b.hits - a.hits || a.keyword.localeCompare(b.keyword, 'zh-CN'),
  )
}
