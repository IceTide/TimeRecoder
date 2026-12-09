import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Play, Pause, Square, Timer, CheckCircle2, Coffee, ShieldAlert } from 'lucide-react'
import { useStore } from '../store/useStore'
import { fmtClock, fmtDuration, fmtDate } from '../utils/time'
import { getSetting } from '../db/database'
import { useFocusGuard } from '../hooks/useFocusGuard'
import { useTodayStart } from '../hooks/useTodayStart'
import SoundscapeCard from '../components/SoundscapeCard'
import GroupedSelect from '../components/GroupedSelect'
import { buildTaskOptionGroups, FREE_FOCUS_VALUE, type SelectOption } from '../utils/taskGroups'

interface Props {
  onToast: (msg: string) => void
  onGoSchedule: () => void
}

const DEFAULT_PRESETS = [25, 50, 90]
const DEFAULT_DAILY_GOAL_MIN = 120

export default function FocusPage({ onToast, onGoSchedule }: Props) {
  const { tasks, projects, focus, startFocus, pauseFocus, resumeFocus, finishFocus, entries, sessions } = useStore()
  const [preset, setPreset] = useState(25)
  const [taskId, setTaskId] = useState<number | undefined>()
  const [presets, setPresets] = useState(DEFAULT_PRESETS)
  const [dailyGoalMin, setDailyGoalMin] = useState(DEFAULT_DAILY_GOAL_MIN)

  useEffect(() => {
    getSetting<number[]>('focusPresets', DEFAULT_PRESETS).then(setPresets)
    getSetting<number>('dailyFocusGoalMin', DEFAULT_DAILY_GOAL_MIN)
      .then((v) => setDailyGoalMin(Math.min(1440, Math.max(10, Number(v) || DEFAULT_DAILY_GOAL_MIN))))
  }, [])
  useEffect(() => { if (presets.length && !presets.includes(preset)) setPreset(presets[0]) }, [presets, preset])

  const todayStart = useTodayStart()
  const todayFocusSec = entries.filter((e) => e.startAt >= todayStart && e.category === 'focus')
    .reduce((s, e) => s + e.durationSec, 0)
  const todaySessions = sessions.filter((s) => s.startAt >= todayStart && s.status === 'completed').length

  // 纯派生视图模型：不改 store、不改 Dexie schema
  const optionGroups = useMemo(() => buildTaskOptionGroups(tasks, projects), [tasks, projects])
  const selectedTask = tasks.find((t) => t.id === taskId)
  const selectedProject = selectedTask?.projectId === undefined
    ? undefined
    : projects.find((p) => p.id === selectedTask.projectId)

  // 今日专注目标：已累计 / 每日目标（目标来自设置，默认 120 分钟）
  const todayFocusMin = Math.round(todayFocusSec / 60)
  const goalSec = Math.max(1, dailyGoalMin) * 60
  const goalProgress = Math.min(1, todayFocusSec / goalSec)
  const goalPct = Math.round(goalProgress * 100)
  const goalReached = todayFocusMin >= dailyGoalMin

  // 计时派生公式保持原样：只替换展示 DOM，不动任何计时语义
  const totalSec = focus ? focus.plannedMin * 60 : preset * 60
  const remainSec = focus ? Math.max(0, totalSec - focus.elapsedSec) : totalSec
  const progress = focus ? Math.min(1, focus.elapsedSec / totalSec) : 0
  const reachedGoal = !!focus && focus.elapsedSec >= focus.plannedMin * 60
  const statusText = !focus
    ? '准备开始'
    : reachedGoal
      ? '目标已到'
      : focus.segmentStartAt === null
        ? '已暂停'
        : '专注进行中'
  // 展示层兜底：pauseCount 在 resume 时才 +1，暂停当下不应显示「0 次」
  const showPauseCount = !!focus && (focus.pauseCount > 0 || focus.segmentStartAt === null)
  const pauseCountShown = focus
    ? (focus.segmentStartAt === null ? Math.max(1, focus.pauseCount) : focus.pauseCount)
    : 0

  // 专注守护：命中屏蔽名单时提醒 + 记数（非侵入，不拦截应用）
  const guard = useFocusGuard((keyword) => {
    onToast(`专注守护：检测到「${keyword}」，回到手头的事`)
    void window.electronAPI?.notify?.('专注守护', `检测到干扰：${keyword}`)
  })

  const handleStart = async () => {
    await startFocus(preset, taskId)
    onToast('专注开始，保持心流 💪')
  }

  const handleFinish = async () => {
    const sec = await finishFocus('aborted')
    onToast(sec && sec >= 60 ? `已结束，记录 ${fmtDuration(sec)}` : '已结束本次专注')
  }

  const handleComplete = async () => {
    const sec = await finishFocus('completed')
    onToast(sec && sec >= 60 ? `已完成，记录 ${fmtDuration(sec)}` : '已记录本次专注')
  }

  /** 触发器摘要：自由专注、普通任务、已完成任务回显三种情况都不留空白 */
  const formatSelectedValue = (option?: SelectOption): ReactNode => {
    if (taskId !== undefined && option === undefined && selectedTask) {
      return (
        <>
          {selectedProject?.color && (
            <span className="gselect-dot" style={{ background: selectedProject.color }} aria-hidden="true" />
          )}
          <span className="gselect-option-label">{selectedTask.title}</span>
        </>
      )
    }
    if (!option || option.value === FREE_FOCUS_VALUE) {
      return <span className="gselect-option-label">{option?.label ?? '自由专注（不关联任务）'}</span>
    }
    return (
      <>
        {selectedProject?.color && (
          <span className="gselect-dot" style={{ background: selectedProject.color }} aria-hidden="true" />
        )}
        <span className="gselect-option-label">{option.label}</span>
      </>
    )
  }

  return (
    <div className="page focus-page">
      <div className="page-head">
        <div>
          <div className="page-title">专注模式</div>
          <div className="page-desc">选定一件事，屏蔽干扰，把时间完整地交给它</div>
        </div>
      </div>

      <div className="focus-wrap">
        <div className="card focus-hero">
          {/* 状态行：文字 chip + 预计时长，取代旧 mono uppercase 状态 */}
          <div className="status-row">
            <span className="status-chip">{statusText}</span>
            <span className="timer-estimate">预计 {focus ? focus.plannedMin : preset} 分钟</span>
          </div>

          {/* 计时块：88px 大数字 + 4px 线性进度，替代旧刻度圆环 */}
          <div className="timer-block">
            <div className="timer-label">剩余时间</div>
            <div className="timer-value">{fmtClock(remainSec)}</div>
            <div className="timer-track">
              <div className="timer-fill" style={{ width: `${progress * 100}%` }} />
              <i className="timer-marker" style={{ left: `${progress * 100}%` }} aria-hidden="true" />
            </div>
            <div className="timer-pct">{Math.round(progress * 100)}%</div>
          </div>

          {reachedGoal && (
            <div className="focus-done-hint">
              <CheckCircle2 size={16} aria-hidden="true" />
              目标时长已到，可以收尾了
            </div>
          )}

          {/* 当前任务固定展示：未开始时明确显示「自由专注 · 未关联任务」 */}
          <div className="focus-current">
            <span className="current-target" aria-hidden="true" />
            <div className="current-text">
              <span className="current-label">当前任务</span>
              <span className="current-title" title={selectedTask ? selectedTask.title : '自由专注 · 未关联任务'}>
                {selectedTask ? selectedTask.title : '自由专注 · 未关联任务'}
              </span>
              {selectedTask && (
                <span className="current-project">
                  {selectedProject?.color && (
                    <span className="gselect-dot" style={{ background: selectedProject.color }} aria-hidden="true" />
                  )}
                  {selectedProject?.name ?? '未分类'}
                </span>
              )}
            </div>
            {showPauseCount && <span className="current-pause">· 已暂停 {pauseCountShown} 次</span>}
          </div>

          {/* 今日专注目标：全页唯一的进度展示，纯色填充、无 tip 光点 */}
          <div className="focus-goal">
            <div className="goal-head">
              <span className="goal-label">今日专注目标</span>
              <b className="goal-pct">{goalPct}%</b>
            </div>
            <div className="goal-track">
              <div className="goal-fill" style={{ width: `${goalProgress * 100}%` }} />
            </div>
            <div className="goal-read">
              <span className="goal-now"><b>{todayFocusMin}</b> / {dailyGoalMin} 分钟</span>
              <span className={`goal-state ${goalReached ? 'reached' : ''}`}>
                {goalReached ? '已达成 · 保持' : '继续专注'}
              </span>
            </div>
          </div>

          <div className="focus-divider" />

          {/* 今日概览：全页唯一，固定在左卡内 */}
          <div className="focus-overview" aria-label="今日概览">
            <div className="overview-title"><Timer size={14} aria-hidden="true" />今日概览</div>
            <div className="overview-stats">
              <div className="overview-stat">
                <span>专注时长</span>
                <strong className="accent">{fmtDuration(todayFocusSec)}</strong>
              </div>
              <div className="overview-stat">
                <span>完成专注</span>
                <strong>{todaySessions} 次</strong>
              </div>
              <div className="overview-stat">
                <span>待办剩余</span>
                <strong>{tasks.filter((t) => t.status !== 'done').length} 项</strong>
              </div>
              <div className="overview-stat">
                <span>日期</span>
                <strong>{fmtDate(Date.now(), 'M月d日')}</strong>
              </div>
            </div>
          </div>

          {focus && guard.distractionCount > 0 && (
            <div className="guard-alert">
              <ShieldAlert size={14} aria-hidden="true" />
              本次专注已检测到 {guard.distractionCount} 次干扰
              {guard.lastHit && <span>· 最近：{guard.lastHit}</span>}
            </div>
          )}

          <div className="focus-controls">
            {!focus ? (
              <button className="btn btn-primary" onClick={handleStart}>
                <Play size={17} fill="currentColor" aria-hidden="true" />开始专注
              </button>
            ) : reachedGoal ? (
              <button className="btn btn-primary" onClick={handleComplete}>
                <CheckCircle2 size={17} aria-hidden="true" />完成并记录
              </button>
            ) : (
              <>
                {focus.segmentStartAt === null
                  ? <button className="btn btn-primary" onClick={resumeFocus}>
                      <Play size={17} fill="currentColor" aria-hidden="true" />继续
                    </button>
                  : <button className="btn btn-ghost" onClick={pauseFocus}>
                      <Pause size={17} aria-hidden="true" />暂停
                    </button>}
                <button className="btn btn-danger" onClick={handleFinish}>
                  <Square size={15} aria-hidden="true" />结束
                </button>
              </>
            )}
          </div>

          {!reachedGoal && (
            <div className="focus-ambient-note">
              {focus ? '保持节奏，你正在变得更好' : '一次只做一件事 · 把时间交给重要的事'}
            </div>
          )}
        </div>

        <div className="focus-side">
          <div className="card card-pad settings-card">
            <div className="card-title">时长设置</div>
            <div className="card-sub">选择预设时长或关联任务</div>

            <div className="setting-section">
              <div className="section-label">预设时长</div>
              <div className="preset-list">
                {presets.map((m) => (
                  <button key={m} className={`preset ${preset === m && !focus ? 'active' : ''}`}
                    disabled={!!focus} onClick={() => setPreset(m)}>
                    {m}<small>分钟</small>
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-section">
              <div className="section-label">关联任务</div>
              <GroupedSelect
                groups={optionGroups}
                value={taskId}
                onChange={(next) => setTaskId(typeof next === 'number' ? next : undefined)}
                disabled={!!focus}
                placeholder="自由专注（不关联任务）"
                ariaLabel="选择关联任务"
                formatValue={formatSelectedValue}
              />
              <div className="setting-hint">完成整段专注将自动标记任务为完成</div>
              <div className="setting-hint">预设时长可在「设置」中自定义</div>
            </div>
          </div>

          <SoundscapeCard onToast={onToast} />

          <button className="btn btn-ghost focus-schedule-btn" onClick={onGoSchedule}>
            <Coffee size={15} aria-hidden="true" /> 看看今天的日程安排
            <span className="schedule-arrow" aria-hidden="true">→</span>
          </button>
        </div>
      </div>

    </div>
  )
}
