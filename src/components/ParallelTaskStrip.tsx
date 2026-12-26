import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, X } from 'lucide-react'
import type { Project, Task } from '../types'

interface Props {
  tasks: Task[]
  projects: Project[]
  live?: boolean
  maxInline?: number
  onComplete?: (task: Task) => void | Promise<void>
  onRemove: (taskId: number) => void
  onClearAll?: () => void
  trailing?: ReactNode
}

interface PopPos {
  left: number
  width: number
  top?: number
  bottom?: number
}

export default function ParallelTaskStrip({
  tasks,
  projects,
  live = false,
  maxInline = 2,
  onComplete,
  onRemove,
  onClearAll,
  trailing,
}: Props) {
  const [popOpen, setPopOpen] = useState(false)
  const [popPos, setPopPos] = useState<PopPos | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  const projectMap = useMemo(() => {
    const m = new Map<number, Project>()
    for (const p of projects) {
      if (p.id !== undefined) m.set(p.id, p)
    }
    return m
  }, [projects])

  // 专注中优先把未完成项排在行内可见位，已完成项顺延到后方/弹层内
  const orderedTasks = useMemo(() => {
    if (!live) return tasks
    const unfinished = tasks.filter((t) => t.status !== 'done')
    const done = tasks.filter((t) => t.status === 'done')
    return [...unfinished, ...done]
  }, [tasks, live])

  const inlineTasks = orderedTasks.slice(0, maxInline)
  const overflowCount = Math.max(0, orderedTasks.length - inlineTasks.length)
  const doneCount = useMemo(() => tasks.filter((t) => t.status === 'done').length, [tasks])

  useEffect(() => {
    if (overflowCount === 0 && popOpen) setPopOpen(false)
  }, [overflowCount, popOpen])

  const updatePos = useCallback(() => {
    const btn = moreBtnRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const width = Math.min(316, vw - 24)
    const left = Math.max(12, Math.min(rect.left, vw - width - 12))
    const spaceBelow = vh - rect.bottom - 14
    const spaceAbove = rect.top - 14
    const openAbove = spaceBelow < 200 && spaceAbove > spaceBelow
    setPopPos(
      openAbove
        ? { left, width, bottom: vh - rect.top + 6 }
        : { left, width, top: rect.bottom + 6 },
    )
  }, [])

  useLayoutEffect(() => {
    if (!popOpen) return
    updatePos()
  }, [popOpen, updatePos])

  useEffect(() => {
    if (!popOpen) return
    const onResize = () => updatePos()
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popRef.current?.contains(e.target)) return
      updatePos()
    }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (moreBtnRef.current?.contains(target)) return
      if (popRef.current?.contains(target)) return
      setPopOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopOpen(false)
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [popOpen, updatePos])

  const popStyle: CSSProperties | undefined = popPos
    ? {
        left: popPos.left,
        width: popPos.width,
        ...(popPos.top !== undefined ? { top: popPos.top } : {}),
        ...(popPos.bottom !== undefined ? { bottom: popPos.bottom } : {}),
      }
    : undefined

  return (
    <div
      className={`hero-parallel-bar ${live ? 'live' : ''}`}
      role="group"
      aria-label={live ? '本轮并行待办' : '已选并行待办'}
    >
      <div className="hero-parallel-inline">
        {inlineTasks.map((t) => {
          const p = t.projectId !== undefined ? projectMap.get(t.projectId) : undefined
          const isDone = live && t.status === 'done'
          return (
            <span
              key={t.id}
              className={`parallel-task-chip ${isDone ? 'done' : ''}`}
              title={t.title}
            >
              {live && onComplete && (
                <button
                  type="button"
                  className={`parallel-chip-check ${isDone ? 'done' : ''}`}
                  disabled={isDone}
                  title={isDone ? '已完成' : '标记此待办完成（不中断当前专注）'}
                  aria-label={`完成待办：${t.title}`}
                  onClick={() => void onComplete(t)}
                >
                  {isDone && <Check size={9} strokeWidth={2.8} />}
                </button>
              )}
              {p && <span className="gselect-dot" style={{ background: p.color }} />}
              <span className="parallel-chip-title truncate">{t.title}</span>
              <button
                type="button"
                className="parallel-chip-remove"
                title={live ? '从本轮移除' : '移除'}
                aria-label={`移除：${t.title}`}
                onClick={() => { if (t.id !== undefined) onRemove(t.id) }}
              >
                <X size={10} />
              </button>
            </span>
          )
        })}

        {overflowCount > 0 && (
          <button
            ref={moreBtnRef}
            type="button"
            className={`parallel-more-btn ${popOpen ? 'open' : ''}`}
            aria-expanded={popOpen}
            title={`查看全部 ${orderedTasks.length} 项并行待办`}
            onClick={() => setPopOpen((v) => !v)}
          >
            <span>+{overflowCount} 项</span>
            <ChevronDown size={11} style={{ transform: popOpen ? 'rotate(180deg)' : undefined, transition: 'transform 0.14s' }} />
          </button>
        )}
      </div>

      {trailing && <div className="hero-parallel-trailing">{trailing}</div>}

      {popOpen && popPos && createPortal(
        <div
          ref={popRef}
          className="parallel-popover"
          style={popStyle}
          role="dialog"
          aria-label="全部并行待办"
        >
          <div className="parallel-popover-head">
            <span className="parallel-popover-title">
              {live ? '本轮并行待办' : '已选并行待办'}
              <span className="parallel-popover-count tabular">{orderedTasks.length}</span>
            </span>
            {live && doneCount > 0 ? (
              <span className="parallel-popover-sub tabular">已完成 {doneCount}/{orderedTasks.length}</span>
            ) : !live && onClearAll ? (
              <button
                type="button"
                className="parallel-popover-clear"
                onClick={() => {
                  onClearAll()
                  setPopOpen(false)
                }}
              >
                清空
              </button>
            ) : null}
          </div>
          <div className="parallel-popover-list">
            {orderedTasks.map((t) => {
              const p = t.projectId !== undefined ? projectMap.get(t.projectId) : undefined
              const isDone = live && t.status === 'done'
              return (
                <div key={t.id} className={`parallel-popover-row ${isDone ? 'done' : ''}`}>
                  {live && onComplete && (
                    <button
                      type="button"
                      className={`parallel-chip-check ${isDone ? 'done' : ''}`}
                      disabled={isDone}
                      title={isDone ? '已完成' : '标记完成（不中断当前专注）'}
                      aria-label={`完成待办：${t.title}`}
                      onClick={() => void onComplete(t)}
                    >
                      {isDone && <Check size={9} strokeWidth={2.8} />}
                    </button>
                  )}
                  <div className="parallel-popover-main">
                    <div className="parallel-popover-name truncate" title={t.title}>{t.title}</div>
                    {(p || t.estimatedMin) && (
                      <div className="parallel-popover-meta">
                        {p && (
                          <span className="parallel-popover-proj">
                            <i style={{ background: p.color }} />
                            {p.name}
                          </span>
                        )}
                        {t.estimatedMin ? <span className="tabular">{t.estimatedMin}m</span> : null}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="parallel-chip-remove"
                    title={live ? '从本轮移除' : '移除'}
                    aria-label={`移除：${t.title}`}
                    onClick={() => { if (t.id !== undefined) onRemove(t.id) }}
                  >
                    <X size={11} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
