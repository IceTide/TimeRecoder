import { Maximize2, Pause, Play, Square } from 'lucide-react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { fmtClock } from '../domain/time'
import { showToast } from '../store/useToastStore'

export default function MiniFocusBar() {
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const tasks = useStore((s) => s.tasks)
  const defaultMin = useStore((s) => s.settings.focusPresets[0] || 25)
  const startFocus = useStore((s) => s.startFocus)
  const pauseFocus = useStore((s) => s.pauseFocus)
  const resumeFocus = useStore((s) => s.resumeFocus)
  const finishFocus = useStore((s) => s.finishFocus)
  const skipBreak = useStore((s) => s.skipBreak)
  const toggleMiniMode = useUIStore((s) => s.toggleMiniMode)

  const taskTitle = focus?.taskId !== undefined
    ? tasks.find((t) => t.id === focus.taskId)?.title
    : undefined

  let label = '准备专注'
  let clock = fmtClock(defaultMin * 60)
  let pct = 0

  if (focus) {
    label = taskTitle || (focus.mode === 'stopwatch' ? '自由正计时' : '自由专注')
    if (focus.mode === 'stopwatch') {
      clock = fmtClock(focus.elapsedSec)
      pct = Math.min(100, (focus.elapsedSec / (60 * 60)) * 100)
    } else {
      const total = focus.plannedMin * 60
      clock = fmtClock(Math.max(0, total - focus.elapsedSec))
      pct = Math.min(100, (focus.elapsedSec / total) * 100)
    }
  } else if (breakTimer) {
    label = breakTimer.kind === 'long' ? '长休息' : '短休息'
    const total = breakTimer.plannedMin * 60
    clock = fmtClock(Math.max(0, total - breakTimer.elapsedSec))
    pct = Math.min(100, (breakTimer.elapsedSec / total) * 100)
  }

  return (
    <div className="mini-bar-shell">
      <div className="mini-bar-top">
        <button className="icon-btn sm" title="还原主窗口" onClick={() => void toggleMiniMode()}>
          <Maximize2 size={13} />
        </button>
        <span className="mini-bar-title" title={label}>{label}</span>
      </div>

      <div className="mini-bar-mid">
        <div className="mini-bar-clock" style={{ color: breakTimer ? 'var(--green)' : undefined }}>
          {clock}
        </div>
        <div className="mini-bar-actions">
          {!focus && !breakTimer && (
            <button
              className="btn sm"
              onClick={() => void startFocus({ mode: 'countdown', plannedMin: defaultMin })}
            >
              <Play size={13} fill="currentColor" />开始
            </button>
          )}
          {breakTimer && (
            <button className="btn ghost sm" onClick={skipBreak}>跳过</button>
          )}
          {focus && (
            <>
              <button
                className="icon-btn"
                title={focus.segmentStartAt === null ? '继续' : '暂停'}
                onClick={() => (focus.segmentStartAt === null ? resumeFocus() : pauseFocus())}
              >
                {focus.segmentStartAt === null ? <Play size={16} /> : <Pause size={16} />}
              </button>
              <button
                className="icon-btn danger"
                title="结束并记录"
                onClick={async () => {
                  await finishFocus('aborted')
                  showToast('已结束并记录专注')
                }}
              >
                <Square size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="mini-bar-track">
        <div
          className="mini-bar-fill"
          style={{
            width: `${pct}%`,
            background: breakTimer ? 'var(--green)' : 'var(--accent)',
          }}
        />
      </div>
    </div>
  )
}
