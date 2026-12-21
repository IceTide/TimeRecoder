import { useEffect, useRef, useState } from 'react'
import {
  BarChart3, CalendarDays, Focus, FolderKanban, ListTodo,
  Moon, Pencil, PictureInPicture2, Plus, Search, Settings2, Sun, Trash2,
} from 'lucide-react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { fmtClock } from '../domain/time'
import appIcon from '../assets/app-icon.png'
import type { Project } from '../types'

export default function SpatialBar() {
  const projects = useStore((s) => s.projects)
  const tasks = useStore((s) => s.tasks)
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const theme = useStore((s) => s.settings.theme)
  const updateSettings = useStore((s) => s.updateSettings)
  const deleteProject = useStore((s) => s.deleteProject)
  const restoreProject = useStore((s) => s.restoreProject)

  const route = useUIStore((s) => s.route)
  const navigate = useUIStore((s) => s.navigate)
  const toggleFloating = useUIStore((s) => s.toggleFloating)
  const setCommandPaletteOpen = useUIStore((s) => s.setCommandPaletteOpen)
  const openProjectModal = useUIStore((s) => s.openProjectModal)

  const [projOpen, setProjOpen] = useState(false)
  const projWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!projOpen) return
    const onDown = (e: MouseEvent) => {
      if (projWrapRef.current && !projWrapRef.current.contains(e.target as Node)) {
        setProjOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProjOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [projOpen])

  const pendingCount = tasks.filter((t) => t.status !== 'done').length
  const currentProject = route.type === 'project' ? projects.find((p) => p.id === route.id) : undefined

  const navItems = [
    { id: 'focus' as const, label: '专注', icon: Focus },
    { id: 'schedule' as const, label: '日程', icon: CalendarDays },
    { id: 'todo' as const, label: '待办', icon: ListTodo, badge: pendingCount > 0 ? pendingCount : undefined },
    { id: 'analytics' as const, label: '分析', icon: BarChart3 },
  ]

  const isRunningOnSubpage = route.type !== 'focus' && Boolean(focus || breakTimer)
  const liveRemain = breakTimer
    ? `休息 ${fmtClock(Math.max(0, breakTimer.plannedMin * 60 - breakTimer.elapsedSec))}`
    : focus
      ? `${focus.segmentStartAt === null ? '已暂停' : focus.mode === 'stopwatch' ? '正计时' : '专注中'} ${
          focus.mode === 'stopwatch'
            ? fmtClock(focus.elapsedSec)
            : fmtClock(Math.max(0, focus.plannedMin * 60 - focus.elapsedSec))
        }`
      : ''

  const handleDeleteProject = async (p: Project) => {
    if (!p.id) return
    const snapshot = await deleteProject(p.id)
    if (route.type === 'project' && route.id === p.id) {
      navigate({ type: 'focus' })
    }
    showToast(`已删除项目「${p.name}」`, {
      variant: 'info',
      action: snapshot ? { label: '撤销', onClick: () => restoreProject(snapshot) } : undefined,
    })
  }

  return (
    <aside className="spatial-bar" aria-label="主导航轨">
      {/* 顶部区：Liquid Glass 品牌徽标 + 项目抽屉触发器 */}
      <div className="rail-top" ref={projWrapRef}>
        <button
          className="rail-brand-btn"
          title="TimeRecoder · 返回专注工作台"
          onClick={() => { setProjOpen(false); navigate({ type: 'focus' }) }}
        >
          <span className="brand-mark" aria-hidden="true">
            <img src={appIcon} alt="" draggable={false} />
          </span>
        </button>

        <button
          className={`rail-util-btn rail-proj-btn ${projOpen || currentProject ? 'active' : ''}`}
          data-action="projects"
          aria-expanded={projOpen}
          title={currentProject ? `当前项目：${currentProject.name}` : `切换或管理项目 (${projects.length})`}
          onClick={() => setProjOpen((v) => !v)}
        >
          {currentProject ? (
            <span className="proj-dot" style={{ background: currentProject.color, width: 9, height: 9 }} />
          ) : (
            <FolderKanban size={16} strokeWidth={1.7} />
          )}
          {projects.length > 0 && !currentProject && (
            <span className="rail-corner-badge tabular">{projects.length}</span>
          )}
        </button>

        {projOpen && (
          <div className="spatial-popover projects-popover" role="menu" aria-label="项目列表">
            <div className="spatial-popover-head">
              <span>工作项目</span>
              <span className="tabular" style={{ color: 'var(--text-mute)', fontSize: 11 }}>{projects.length} 个</span>
            </div>

            <div className="projects-popover-list">
              {projects.length === 0 ? (
                <div className="projects-popover-empty">暂无项目，点击下方创建</div>
              ) : (
                projects.map((p) => {
                  const active = route.type === 'project' && route.id === p.id
                  return (
                    <div
                      key={p.id}
                      className={`proj-pop-item ${active ? 'active' : ''}`}
                      role="menuitem"
                      tabIndex={0}
                      onClick={() => {
                        if (p.id !== undefined) {
                          navigate({ type: 'project', id: p.id })
                          setProjOpen(false)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && p.id !== undefined) {
                          navigate({ type: 'project', id: p.id })
                          setProjOpen(false)
                        }
                      }}
                    >
                      <span className="proj-dot" style={{ background: p.color }} />
                      <span className="proj-pop-name truncate">{p.name}</span>
                      <div className="proj-pop-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          className="icon-btn sm"
                          title="编辑项目"
                          onClick={() => {
                            if (p.id !== undefined) {
                              openProjectModal(p.id)
                              setProjOpen(false)
                            }
                          }}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          className="icon-btn sm danger"
                          title="删除项目"
                          onClick={() => void handleDeleteProject(p)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            <div className="spatial-popover-foot">
              <button
                className="proj-pop-create"
                onClick={() => {
                  openProjectModal('new')
                  setProjOpen(false)
                }}
              >
                <Plus size={13} strokeWidth={2} />
                <span>新建项目</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <span className="rail-divider" aria-hidden="true" />

      {/* 中部主导航：纵向精密图徽 + 微标签 + 左侧发光刃 */}
      <nav className="spatial-nav-dock" aria-label="主导航">
        {navItems.map((item) => {
          const Icon = item.icon
          const active = route.type === item.id
          const showLive = item.id === 'focus' && isRunningOnSubpage
          return (
            <button
              key={item.id}
              data-route={item.id}
              className={`spatial-nav-btn rail-nav-btn ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={showLive ? `返回专注工作台 · ${liveRemain}` : item.label}
              onClick={() => navigate({ type: item.id })}
            >
              <span className="rail-icon-wrap">
                <Icon size={18} strokeWidth={active ? 2 : 1.65} />
                {item.badge !== undefined && <span className="spatial-nav-badge rail-nav-badge tabular">{item.badge}</span>}
                {showLive && (
                  <span
                    className={`rail-live-dot status-dot ${breakTimer ? 'live' : focus?.segmentStartAt === null ? 'idle' : 'accent'}`}
                    aria-hidden="true"
                  />
                )}
              </span>
              <span className="rail-nav-label">{item.label}</span>
            </button>
          )
        })}
      </nav>

      {/* 底部工具区：命令面板 + 主题 + 独立悬浮窗 + 设置 */}
      <div className="rail-bottom">
        <span className="rail-divider" aria-hidden="true" />
        <button
          className="rail-util-btn"
          data-action="search"
          aria-label="命令面板"
          title="命令面板 (Ctrl+K)"
          onClick={() => setCommandPaletteOpen(true)}
        >
          <Search size={16} strokeWidth={1.75} />
        </button>
        <button
          className="rail-util-btn"
          data-action="theme"
          aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
          title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
          onClick={() => void updateSettings({ theme: theme === 'dark' ? 'light' : 'dark' })}
        >
          {theme === 'dark' ? <Sun size={16} strokeWidth={1.75} /> : <Moon size={16} strokeWidth={1.75} />}
        </button>
        <button
          className="rail-util-btn"
          data-action="floating"
          aria-label="悬浮窗"
          title="打开 / 关闭独立悬浮窗 (Ctrl+Shift+M)"
          onClick={() => void toggleFloating()}
        >
          <PictureInPicture2 size={16} strokeWidth={1.75} />
        </button>
        <button
          className={`rail-util-btn ${route.type === 'settings' ? 'active' : ''}`}
          data-action="settings"
          aria-label="设置"
          title="设置 (Ctrl+,)"
          onClick={() => navigate({ type: 'settings' })}
        >
          <Settings2 size={16} strokeWidth={1.75} />
        </button>
      </div>
    </aside>
  )
}
