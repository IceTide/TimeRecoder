import type { ClassifyRule, TimeCategory } from '../types'

/**
 * 默认归类规则：覆盖主流开发、设计、知识管理、会议协作与浏览器站点。
 * 顺序即优先级：越靠前越先匹配。
 */
export const DEFAULT_AUTO_RULES: ClassifyRule[] = [
  // 沟通协作 → 会议
  { id: 'meet-zoom', keyword: 'zoom', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-teams', keyword: 'teams', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-dingtalk', keyword: 'dingtalk', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-ding', keyword: '钉钉', category: 'meeting', enabled: true, scope: 'title' },
  { id: 'meet-feishu', keyword: 'feishu', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-lark', keyword: 'lark', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-wxwork', keyword: 'wxwork', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-qywx', keyword: '企业微信', category: 'meeting', enabled: true, scope: 'title' },
  { id: 'meet-slack', keyword: 'slack', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-tencent', keyword: 'wemeet', category: 'meeting', enabled: true, scope: 'app' },
  { id: 'meet-tencent-cn', keyword: '腾讯会议', category: 'meeting', enabled: true, scope: 'title' },
  { id: 'meet-google', keyword: 'google meet', category: 'meeting', enabled: true, scope: 'title' },
  // 开发工具 / 设计 / 终端 → 专注
  { id: 'focus-code', keyword: 'code', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-vscode', keyword: 'vscode', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-cursor', keyword: 'cursor', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-windsurf', keyword: 'windsurf', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-jetbrains', keyword: 'jetbrains', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-idea', keyword: 'idea', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-webstorm', keyword: 'webstorm', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-pycharm', keyword: 'pycharm', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-figma', keyword: 'figma', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-sketch', keyword: 'sketch', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-terminal', keyword: 'terminal', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-wezterm', keyword: 'wezterm', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-powershell', keyword: 'powershell', category: 'focus', enabled: true, scope: 'app' },
  { id: 'focus-obsidian', keyword: 'obsidian', category: 'focus', enabled: true, scope: 'app' },
  // 文档 / 邮件 → 行政事务
  { id: 'admin-excel', keyword: 'excel', category: 'admin', enabled: true, scope: 'app' },
  { id: 'admin-word', keyword: 'winword', category: 'admin', enabled: true, scope: 'app' },
  { id: 'admin-ppt', keyword: 'powerpnt', category: 'admin', enabled: true, scope: 'app' },
  { id: 'admin-outlook', keyword: 'outlook', category: 'admin', enabled: true, scope: 'app' },
  { id: 'admin-mail', keyword: 'mail', category: 'admin', enabled: true, scope: 'app' },
  { id: 'admin-notion', keyword: 'notion', category: 'admin', enabled: true, scope: 'app' },
  // 浏览器站点 → 细粒度归类（排在通用浏览器规则之前）
  { id: 'site-github', keyword: 'github', category: 'focus', enabled: true, scope: 'title' },
  { id: 'site-linear', keyword: 'linear', category: 'focus', enabled: true, scope: 'title' },
  { id: 'site-youtube', keyword: 'youtube', category: 'learning', enabled: true, scope: 'title' },
  { id: 'site-bilibili', keyword: 'bilibili', category: 'learning', enabled: true, scope: 'title' },
  { id: 'site-ding-web', keyword: '钉钉', category: 'meeting', enabled: true, scope: 'title' },
  // 通用浏览器 → 学习（兜底）
  { id: 'learn-chrome', keyword: 'chrome', category: 'learning', enabled: true, scope: 'app' },
  { id: 'learn-edge', keyword: 'msedge', category: 'learning', enabled: true, scope: 'app' },
  { id: 'learn-firefox', keyword: 'firefox', category: 'learning', enabled: true, scope: 'app' },
  { id: 'learn-safari', keyword: 'safari', category: 'learning', enabled: true, scope: 'app' },
  { id: 'learn-arc', keyword: 'arc', category: 'learning', enabled: true, scope: 'app' },
]

export const FALLBACK_CATEGORY: TimeCategory = 'other'

export function classifyWindow(app: string, title: string, rules: ClassifyRule[]): TimeCategory {
  const appLower = app.toLowerCase()
  const titleLower = title.toLowerCase()
  for (const rule of rules) {
    if (!rule.enabled) continue
    const keyword = rule.keyword.trim().toLowerCase()
    if (!keyword) continue
    const scope = rule.scope ?? 'both'
    if (scope === 'app' && appLower.includes(keyword)) return rule.category
    if (scope === 'title' && titleLower.includes(keyword)) return rule.category
    if (scope === 'both' && (appLower.includes(keyword) || titleLower.includes(keyword))) return rule.category
  }
  return FALLBACK_CATEGORY
}

export function isSelfWindow(app: string, title: string): boolean {
  const a = (app || '').toLowerCase()
  const t = (title || '').toLowerCase()
  if (a.includes('timerecoder')) return true
  return a.includes('electron') && (t.includes('timerecoder') || t.includes('时间控制台'))
}

export function makeRuleId(): string {
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}
