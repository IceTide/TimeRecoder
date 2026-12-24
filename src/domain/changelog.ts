export const APP_FALLBACK_VERSION = '1.0.4'

export interface ReleaseHighlight {
  icon: 'cpu' | 'music' | 'storage' | 'clock'
  title: string
  description: string
}

export interface ReleaseNote {
  version: string
  date: string
  headline: string
  summary: string
  highlights: ReleaseHighlight[]
  improvements: string[]
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '1.0.4',
    date: '2026-12-24',
    headline: '原生架构焕新，轻盈更稳定',
    summary: '迁移至 Tauri 2 原生内核，更低内存占用与更流畅的专注体验。',
    highlights: [
      {
        icon: 'cpu',
        title: 'Tauri 2 原生内核',
        description: '安装包精简至约 3 MB，降低后台常驻内存；窗口缩放拖动流畅无闪烁。',
      },
      {
        icon: 'music',
        title: '系统媒体播控与酷狗兼容',
        description: '接入 Windows 系统媒体控制并兼容酷狗音乐，工作台与悬浮窗皆可切歌。',
      },
      {
        icon: 'storage',
        title: '旧版自动迁移与自定义目录',
        description: '从 1.0.3 升级自动备份校验并清理旧缓存，支持自由更改存储位置。',
      },
      {
        icon: 'clock',
        title: '悬浮窗稳固与精准日程专注',
        description: '修复悬浮窗倒计时偶发停滞；日程提醒快捷专注采用对应计划时长。',
      },
    ],
    improvements: [
      '外观设置新增毛玻璃透明度滑块，主窗口与悬浮窗实时联动',
      '专注期间自动记录前台应用构成，结束后沉淀至时间线与复盘',
      '优化悬浮窗悬停自动收起拖动体验与日程拖拽创建中心对齐',
    ],
  },
]

export function normalizeVersion(v: string | null | undefined): string {
  if (!v) return ''
  return v.trim().replace(/^v/i, '')
}

function parseSemverParts(v: string): [number, number, number] | null {
  const clean = normalizeVersion(v).split('-')[0]
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(clean)
  if (!m) return null
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)]
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a)
  const pb = parseSemverParts(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1
    if (pa[i] < pb[i]) return -1
  }
  return 0
}

export function shouldShowWhatsNew(
  currentVersion: string,
  lastSeenVersion: string | null | undefined,
): boolean {
  const cur = normalizeVersion(currentVersion)
  if (!parseSemverParts(cur)) return false
  const prev = normalizeVersion(lastSeenVersion)
  if (!prev || !parseSemverParts(prev)) return true
  return compareSemver(cur, prev) > 0
}

export function getReleaseNoteForVersion(version: string): ReleaseNote {
  const normalized = normalizeVersion(version)
  return RELEASE_NOTES.find((n) => normalizeVersion(n.version) === normalized) ?? RELEASE_NOTES[0]
}
