import { useState } from 'react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { buildFloatingPayload } from '../hooks/useGlobalTimers'
import { useMediaControl } from '../hooks/useMediaControl'
import { showToast } from '../store/useToastStore'
import { RizeFloatingShell, StandaloneFloatingWidget } from './FloatingShell'
import type { FloatingCommand } from '../types'

export { StandaloneFloatingWidget }

/**
 * 应用内可拖拽 Rize 悬浮窗预览（浏览器或手动开启时使用）
 */
export default function FloatingWidget({ standalone = false }: { standalone?: boolean }) {
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const completedBanner = useStore((s) => s.completedBanner)
  const endingSoonPrompt = useStore((s) => s.endingSoonPrompt)
  const breakCompletedPrompt = useStore((s) => s.breakCompletedPrompt)
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const events = useStore((s) => s.events)
  const entries = useStore((s) => s.entries)
  const sessions = useStore((s) => s.sessions)
  const settings = useStore((s) => s.settings)
  const startFocus = useStore((s) => s.startFocus)
  const pauseFocus = useStore((s) => s.pauseFocus)
  const resumeFocus = useStore((s) => s.resumeFocus)
  const extendFocus = useStore((s) => s.extendFocus)
  const finishFocus = useStore((s) => s.finishFocus)
  const startBreak = useStore((s) => s.startBreak)
  const extendBreak = useStore((s) => s.extendBreak)
  const skipBreak = useStore((s) => s.skipBreak)
  const dismissCompletedBanner = useStore((s) => s.dismissCompletedBanner)
  const dismissEndingSoon = useStore((s) => s.dismissEndingSoon)
  const dismissBreakCompleted = useStore((s) => s.dismissBreakCompleted)
  const confirmNextFocus = useStore((s) => s.confirmNextFocus)
  const completeTask = useStore((s) => s.completeTask)
  const toggleFocusTask = useStore((s) => s.toggleFocusTask)
  const updateSettings = useStore((s) => s.updateSettings)

  const open = useUIStore((s) => s.floatingPreviewOpen)
  const setOpen = useUIStore((s) => s.setFloatingPreviewOpen)
  const navigate = useUIStore((s) => s.navigate)

  const { media, control: mediaControl } = useMediaControl()
  const [pos, setPos] = useState<{ x: number; y: number }>(() => ({
    x: Math.max(16, window.innerWidth - 18),
    y: 16,
  }))

  if (standalone) return <StandaloneFloatingWidget />
  if (!open) return null

  void tasks; void projects; void events; void entries; void sessions; void focus; void breakTimer; void completedBanner; void endingSoonPrompt; void breakCompletedPrompt
  const payload = buildFloatingPayload(useStore.getState(), Date.now())

  const handleCmd = (cmd: FloatingCommand) => {
    if (cmd.type === 'start') {
      const min = cmd.plannedMin ?? (settings.focusPresets[0] || 25)
      if (!useStore.getState().focus || cmd.replaceActive) {
        void startFocus({
          mode: 'countdown',
          plannedMin: min,
          taskId: cmd.taskId,
          taskIds: cmd.taskIds,
          projectId: cmd.projectId,
          customLabel: cmd.label,
          replaceActive: cmd.replaceActive,
        })
        showToast(cmd.replaceActive ? `已切换为 ${min} 分钟日程专注` : `已开始 ${min} 分钟专注`, { variant: 'success' })
      } else {
        navigate({ type: 'focus' })
      }
    } else if (cmd.type === 'toggle-focus-task') {
      if (useStore.getState().focus) {
        toggleFocusTask(cmd.taskId)
      }
    } else if (cmd.type === 'start-break') {
      const breakMin = cmd.plannedMin
      const runBreak = () => {
        startBreak(cmd.kind ?? 'short', breakMin)
        showToast(breakMin ? `已开始 ${breakMin} 分钟休息` : '已开始休息', { variant: 'info' })
      }
      if (cmd.replaceActive && useStore.getState().focus) {
        void finishFocus('aborted').then(runBreak)
      } else if (!useStore.getState().focus && !useStore.getState().breakTimer) {
        runBreak()
      }
    } else if (cmd.type === 'pause') pauseFocus()
    else if (cmd.type === 'resume') resumeFocus()
    else if (cmd.type === 'extend') { extendFocus(cmd.minutes); showToast(`已延长 ${cmd.minutes} 分钟`) }
    else if (cmd.type === 'extend-break') { extendBreak(cmd.minutes); showToast(`休息已延长 ${cmd.minutes} 分钟`, { variant: 'info' }) }
    else if (cmd.type === 'finish') {
      void finishFocus('aborted').then(() => showToast('已结束并记录本次专注'))
    } else if (cmd.type === 'skip-break') skipBreak()
    else if (cmd.type === 'dismiss-completed') dismissCompletedBanner()
    else if (cmd.type === 'dismiss-ending-soon') dismissEndingSoon(cmd.promptKey)
    else if (cmd.type === 'dismiss-break-completed') dismissBreakCompleted()
    else if (cmd.type === 'confirm-next-focus') void confirmNextFocus()
    else if (cmd.type === 'set-continuous-mode') void updateSettings({ continuousMode: cmd.enabled })
    else if (cmd.type === 'show-main') navigate({ type: 'focus' })
    else if (cmd.type === 'close-floating') setOpen(false)
    else if (cmd.type === 'set-style') void updateSettings({ floatingWidgetStyle: cmd.style })
    else if (cmd.type === 'set-auto-hide') void updateSettings({ floatingAutoHide: cmd.enabled })
    else if (cmd.type === 'set-locked') {
      void updateSettings({ floatingLocked: cmd.enabled })
      showToast(
        cmd.enabled
          ? '悬浮窗已锁定（鼠标穿透），按 Ctrl+Shift+L 或点击专注页顶部即可解锁'
          : '悬浮窗已解锁',
        { variant: 'info' },
      )
    }
    else if (cmd.type === 'set-show-todos') void updateSettings({ floatingShowTodos: cmd.enabled })
    else if (cmd.type === 'set-show-schedule') void updateSettings({ floatingShowSchedule: cmd.enabled })
    else if (cmd.type === 'set-floating-opacity') void updateSettings({ floatingOpacity: cmd.opacity })
    else if (cmd.type === 'set-floating-scale') void updateSettings({ floatingScale: cmd.scale })
    else if (cmd.type === 'complete-task') {
      void completeTask(cmd.taskId).then(() => showToast('已完成待办任务', { variant: 'success' }))
    } else if (cmd.type === 'open-todos') navigate({ type: 'todo' })
    else if (cmd.type === 'open-schedule') navigate({ type: 'schedule' })
    else if (cmd.type === 'media-toggle') void mediaControl('toggle')
    else if (cmd.type === 'media-prev') void mediaControl('previous')
    else if (cmd.type === 'media-next') void mediaControl('next')
  }

  return (
    <div
      className="rize-host"
      style={{ right: Math.max(12, window.innerWidth - pos.x), top: pos.y }}
    >
      <RizeFloatingShell
        state={payload}
        media={media}
        standalone={false}
        onCmd={handleCmd}
        inAppPos={pos}
        onInAppMove={(nx, ny) => setPos({ x: nx, y: ny })}
      />
    </div>
  )
}
