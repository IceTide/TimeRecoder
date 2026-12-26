import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BarChart3, CalendarDays, Download, Focus, FolderKanban, Keyboard,
  ListTodo, Lock, Moon, Music2, Pause, PictureInPicture2, Play, Plus, Repeat, Search,
  Settings2, SkipBack, SkipForward, Square, Sun, Timer, Unlock,
} from 'lucide-react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { useMediaControl } from '../hooks/useMediaControl'
import { matchProjectByName, parseTaskInput } from '../domain/taskInput'
import { exportBackup } from '../db/database'
import { downloadBlob } from '../domain/reportExport'

interface CommandItem {
  id: string
  group: string
  label: string
  meta?: string
  icon: typeof Focus
  run: () => void | Promise<void>
}

export default function CommandPalette() {
  const open = useUIStore((s) => s.commandPaletteOpen)
  const setOpen = useUIStore((s) => s.setCommandPaletteOpen)
  const navigate = useUIStore((s) => s.navigate)
  const toggleFloating = useUIStore((s) => s.toggleFloating)
  const setShortcutsOpen = useUIStore((s) => s.setShortcutsOpen)
  const openProjectModal = useUIStore((s) => s.openProjectModal)
  const { media, control: mediaControl } = useMediaControl()

  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const focus = useStore((s) => s.focus)
  const settings = useStore((s) => s.settings)
  const startFocus = useStore((s) => s.startFocus)
  const pauseFocus = useStore((s) => s.pauseFocus)
  const resumeFocus = useStore((s) => s.resumeFocus)
  const finishFocus = useStore((s) => s.finishFocus)
  const addTask = useStore((s) => s.addTask)
  const updateSettings = useStore((s) => s.updateSettings)

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIndex(0)
      return
    }
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }, [open])

  const allItems = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = []
    const q = query.trim()

    if (q) {
      list.push({
        id: 'quick-add-task',
        group: '快速创建',
        label: `创建待办任务：「${q}」`,
        meta: '支持自然语言',
        icon: Plus,
        run: async () => {
          const parsed = parseTaskInput(q)
          const proj = matchProjectByName(projects, parsed.projectName)
          await addTask({
            title: parsed.title,
            projectId: proj?.id,
            priority: parsed.priority ?? 'medium',
            status: 'todo',
            estimatedMin: parsed.estimatedMin,
            dueDate: parsed.dueDate,
            tags: parsed.tags,
            recurrence: parsed.recurrence ?? 'none',
            subtasks: [],
            createdAt: Date.now(),
          })
          showToast(`已创建任务「${parsed.title}」`, { variant: 'success' })
        },
      })
    }

    // 专注控制
    if (focus) {
      list.push({
        id: 'focus-toggle-pause',
        group: '专注控制',
        label: focus.segmentStartAt === null ? '继续当前专注' : '暂停当前专注',
        icon: focus.segmentStartAt === null ? Play : Pause,
        run: () => (focus.segmentStartAt === null ? resumeFocus() : pauseFocus()),
      })
      list.push({
        id: 'focus-stop',
        group: '专注控制',
        label: '结束并记录当前专注',
        icon: Square,
        run: async () => {
          await finishFocus('aborted')
          showToast('专注已结束并记录', { variant: 'info' })
        },
      })
    } else {
      for (const m of settings.focusPresets.slice(0, 3)) {
        list.push({
          id: `focus-start-${m}`,
          group: '专注控制',
          label: `开始 ${m} 分钟专注`,
          icon: Play,
          run: async () => {
            await startFocus({ mode: 'countdown', plannedMin: m })
            navigate({ type: 'focus' })
          },
        })
      }
      list.push({
        id: 'focus-stopwatch',
        group: '专注控制',
        label: '开始自由正计时（Flowtime）',
        icon: Timer,
        run: async () => {
          await startFocus({ mode: 'stopwatch' })
          navigate({ type: 'focus' })
        },
      })
    }

    // 页面导航
    list.push(
      { id: 'nav-focus', group: '跳转', label: '专注工作台', meta: 'Ctrl 1', icon: Focus, run: () => navigate({ type: 'focus' }) },
      { id: 'nav-schedule', group: '跳转', label: '日程安排', meta: 'Ctrl 2', icon: CalendarDays, run: () => navigate({ type: 'schedule' }) },
      { id: 'nav-todo', group: '跳转', label: '待办任务', meta: 'Ctrl 3', icon: ListTodo, run: () => navigate({ type: 'todo' }) },
      { id: 'nav-analytics', group: '跳转', label: '分析与报告', meta: 'Ctrl 4', icon: BarChart3, run: () => navigate({ type: 'analytics', tab: 'overview' }) },
      { id: 'nav-settings', group: '跳转', label: '设置', meta: 'Ctrl ,', icon: Settings2, run: () => navigate({ type: 'settings' }) },
    )

    // 项目跳转
    for (const p of projects) {
      if (p.id === undefined) continue
      list.push({
        id: `proj-${p.id}`,
        group: '项目',
        label: `打开项目：${p.name}`,
        icon: FolderKanban,
        run: () => navigate({ type: 'project', id: p.id! }),
      })
    }

    // 快捷动作
    list.push(
      { id: 'act-new-proj', group: '操作', label: '新建项目', icon: Plus, run: () => openProjectModal('new') },
      {
        id: 'act-continuous-mode',
        group: '操作',
        label: settings.continuousMode ? '关闭持续专注循环模式' : '开启持续专注循环模式（专注↔休息）',
        icon: Repeat,
        run: async () => {
          const next = !settings.continuousMode
          await updateSettings({ continuousMode: next })
          showToast(
            next
              ? '已开启持续循环模式：到期前 1 分钟询问延时，切换均需手动确认'
              : '已关闭持续循环模式',
            { variant: 'info' },
          )
        },
      },
      { id: 'act-mini', group: '操作', label: '打开 / 关闭独立玻璃悬浮窗', meta: 'Ctrl Shift M', icon: PictureInPicture2, run: () => void toggleFloating() },
      {
        id: 'act-float-lock',
        group: '操作',
        label: settings.floatingLocked ? '解锁桌面悬浮窗' : '锁定桌面悬浮窗（鼠标穿透）',
        meta: 'Ctrl Shift L',
        icon: settings.floatingLocked ? Unlock : Lock,
        run: async () => {
          const next = !settings.floatingLocked
          await updateSettings({ floatingLocked: next })
          showToast(
            next
              ? '悬浮窗已锁定（鼠标穿透），按 Ctrl+Shift+L 可随时解锁'
              : '悬浮窗已解锁，恢复拖拽与点击交互',
            { variant: 'info' },
          )
        },
      },
      {
        id: 'act-media-toggle',
        group: '系统媒体',
        label: media.playing ? '暂停系统音乐' : '播放系统音乐',
        meta: media.hasSession ? (media.title || media.sourceAppName) : (media.supported ? '未检测到媒体' : '仅桌面端'),
        icon: media.playing ? Pause : Music2,
        run: async () => {
          const ok = await mediaControl('toggle')
          if (!ok) showToast('当前没有可控制的系统媒体', { variant: 'warning' })
        },
      },
      {
        id: 'act-media-next',
        group: '系统媒体',
        label: '下一首（系统媒体）',
        meta: media.hasSession ? media.sourceAppName : undefined,
        icon: SkipForward,
        run: async () => {
          const ok = await mediaControl('next')
          if (!ok) showToast('当前无法切换下一首', { variant: 'warning' })
        },
      },
      {
        id: 'act-media-prev',
        group: '系统媒体',
        label: '上一首（系统媒体）',
        meta: media.hasSession ? media.sourceAppName : undefined,
        icon: SkipBack,
        run: async () => {
          const ok = await mediaControl('previous')
          if (!ok) showToast('当前无法切换上一首', { variant: 'warning' })
        },
      },
      {
        id: 'act-theme',
        group: '操作',
        label: settings.theme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        icon: settings.theme === 'dark' ? Sun : Moon,
        run: () => void updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' }),
      },
      { id: 'act-shortcuts', group: '操作', label: '查看快捷键速查表', meta: '?', icon: Keyboard, run: () => setShortcutsOpen(true) },
      {
        id: 'act-backup',
        group: '操作',
        label: '导出 JSON 数据备份',
        icon: Download,
        run: async () => {
          const data = await exportBackup()
          downloadBlob(
            new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
            `timerecoder-backup-${new Date().toISOString().slice(0, 10)}.json`,
          )
          showToast('备份已导出', { variant: 'success' })
        },
      },
    )

    // 搜索未完成任务
    const activeTasks = tasks.filter((t) => t.status !== 'done').slice(0, 40)
    for (const t of activeTasks) {
      list.push({
        id: `task-${t.id}`,
        group: '开始任务专注',
        label: t.title,
        meta: t.estimatedMin ? `${t.estimatedMin} 分钟` : '开始专注',
        icon: Play,
        run: async () => {
          if (focus) {
            navigate({ type: 'focus' })
            showToast('当前已有进行中的专注', { variant: 'warning' })
            return
          }
          await startFocus({
            mode: 'countdown',
            plannedMin: t.estimatedMin || settings.focusPresets[0] || 25,
            taskId: t.id,
          })
          navigate({ type: 'focus' })
          showToast(`已开始专注「${t.title}」`, { variant: 'success' })
        },
      })
    }

    if (!q) return list
    const lower = q.toLowerCase()
    return list.filter(
      (item) =>
        item.id === 'quick-add-task' ||
        item.label.toLowerCase().includes(lower) ||
        item.group.toLowerCase().includes(lower),
    )
  }, [
    query, projects, tasks, focus, settings,
    startFocus, pauseFocus, resumeFocus, finishFocus,
    addTask, navigate, toggleFloating, setShortcutsOpen, openProjectModal, updateSettings,
  ])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  if (!open) return null

  const runItem = async (item?: CommandItem) => {
    if (!item) return
    setOpen(false)
    await item.run()
  }

  // 分组渲染
  const groups: { name: string; items: { item: CommandItem; flatIdx: number }[] }[] = []
  allItems.forEach((item, flatIdx) => {
    let g = groups.find((x) => x.name === item.group)
    if (!g) {
      g = { name: item.group, items: [] }
      groups.push(g)
    }
    g.items.push({ item, flatIdx })
  })

  return (
    <div className="palette-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false) }}>
      <div className="palette-box" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="palette-input-wrap">
          <Search size={17} />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder="搜索页面、任务、命令，或直接输入新任务…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setOpen(false) }
              else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIndex((i) => (allItems.length ? (i + 1) % allItems.length : 0))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIndex((i) => (allItems.length ? (i - 1 + allItems.length) % allItems.length : 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                void runItem(allItems[activeIndex])
              }
            }}
          />
          <kbd className="kbd">Esc</kbd>
        </div>

        <div className="palette-list">
          {groups.map((g) => (
            <div key={g.name}>
              <div className="palette-group">{g.name}</div>
              {g.items.map(({ item, flatIdx }) => {
                const Icon = item.icon
                return (
                  <button
                    key={item.id}
                    className={`palette-item ${flatIdx === activeIndex ? 'active' : ''}`}
                    onMouseEnter={() => setActiveIndex(flatIdx)}
                    onClick={() => void runItem(item)}
                  >
                    <Icon size={15} style={{ opacity: 0.85, flexShrink: 0 }} />
                    <span className="truncate">{item.label}</span>
                    {item.meta && <span className="palette-item-meta">{item.meta}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>

        <div className="palette-foot">
          <span><kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> 选择</span>
          <span><kbd className="kbd">Enter</kbd> 执行</span>
          <span>支持自然语言：如「明天 15:00 评审 !高 @产品」</span>
        </div>
      </div>
    </div>
  )
}
