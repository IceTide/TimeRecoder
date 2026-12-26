export const APP_FALLBACK_VERSION = '1.0.5'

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
    version: '1.0.5',
    date: '2026-12-26',
    headline: '持续循环专注、全穿透悬浮窗与无感迁移修复',
    summary: '专注与休息闭环全面升级，修复 v1.0.3 自动迁移并支持一键直编项目任务。',
    highlights: [
      {
        icon: 'clock',
        title: '持续模式与并行多任务专注',
        description: '开启持续模式后，专注到期前 1 分钟主动询问延时，手动确认进入休息与下一轮专注；支持单轮并行推进多项待办。',
      },
      {
        icon: 'cpu',
        title: '悬浮窗锁定穿透与沉浸休息态',
        description: '新增全穿透锁定（Ctrl+Shift+L）、透明度/大小调节、待办与今日日程卡片、专注完成休息提醒及森屿绿呼吸休息态。',
      },
      {
        icon: 'storage',
        title: 'v1.0.3 自动无感迁移与孤儿库抢救',
        description: '纯 Rust 重映射旧版 IndexedDB LevelDB 源标识，首次启动无感恢复全部历史数据，并可自动抢救曾受 1.0.4 影响的残留数据。',
      },
      {
        icon: 'music',
        title: '项目任务直编与专注媒体联动',
        description: '项目详情页支持点击编辑详情、双击行内改名与一键切优先级；专注启动时支持可选自动暂停外部音乐播放。',
      },
    ],
    improvements: [
      '全局隐藏视觉冗余滚动条并保留滚轮/触控板流畅滚动，设置左侧导航栏固定停靠',
      '优化待办多任务选择列表滚轮滚动、排期弹窗与日程冲突防重复提示',
      '「设置 → 关于」新增 GitHub 仓库入口，并优化 Windows 原生窗口拖动与后台能耗',
    ],
  },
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
