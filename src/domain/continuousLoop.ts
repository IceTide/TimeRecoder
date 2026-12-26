import type { BreakCompletedPrompt, FloatingEndingSoonPrompt, FocusMode, Task } from '../types'
import { formatParallelTasksLabel, normalizeTaskIds } from './focusTasks'

export interface CycleContext {
  plannedMin: number
  taskIds: number[]
  projectId?: number
  customLabel?: string
}

export function endingSoonThresholdSec(plannedMin: number): number {
  return plannedMin >= 2 ? 60 : 30
}

export function evaluateEndingSoonPrompt(input: {
  continuousMode: boolean
  sessionId: number
  mode: FocusMode
  isPaused: boolean
  plannedMin: number
  elapsedSec: number
  label: string
  dismissedKey: string | null
}): FloatingEndingSoonPrompt | null {
  if (!input.continuousMode || input.mode !== 'countdown' || input.isPaused) {
    return null
  }
  const plannedMin = Math.max(1, Math.round(input.plannedMin))
  const remainingSec = Math.max(0, Math.ceil(plannedMin * 60 - input.elapsedSec))
  const threshold = endingSoonThresholdSec(plannedMin)
  if (remainingSec <= 0 || remainingSec > threshold) {
    return null
  }
  const promptKey = `${input.sessionId}:${plannedMin}`
  if (input.dismissedKey === promptKey) {
    return null
  }
  return {
    sessionId: input.sessionId,
    plannedMin,
    remainingSec,
    promptKey,
    label: input.label,
  }
}

export function buildBreakCompletedPrompt(input: {
  breakKind: 'short' | 'long'
  breakPlannedMin: number
  completedAt: number
  cycle: CycleContext | null
  tasks: Pick<Task, 'id' | 'title' | 'status' | 'projectId'>[]
  defaultFocusMin: number
}): BreakCompletedPrompt {
  const safeDefault = Math.max(1, Math.min(1440, Math.round(input.defaultFocusMin || 25)))
  const nextFocusMin = input.cycle?.plannedMin && input.cycle.plannedMin > 0
    ? Math.max(1, Math.min(1440, Math.round(input.cycle.plannedMin)))
    : safeDefault

  const unfinishedSet = new Set(
    input.tasks
      .filter((t): t is Pick<Task, 'id' | 'title' | 'status' | 'projectId'> & { id: number } => (
        typeof t.id === 'number' && t.status !== 'done'
      ))
      .map((t) => t.id),
  )
  const rawIds = normalizeTaskIds(input.cycle?.taskIds, undefined)
  const remainingIds = rawIds.filter((id) => unfinishedSet.has(id))
  const nextCustomLabel = remainingIds.length === 0 ? input.cycle?.customLabel : undefined
  const nextTaskTitle = remainingIds.length > 0
    ? formatParallelTasksLabel(input.tasks as Task[], remainingIds, '')
    : nextCustomLabel

  const firstTaskProj = remainingIds
    .map((id) => input.tasks.find((t) => t.id === id)?.projectId)
    .find((pid): pid is number => pid !== undefined)

  return {
    breakKind: input.breakKind,
    breakPlannedMin: Math.max(1, Math.round(input.breakPlannedMin)),
    completedAt: input.completedAt,
    nextFocusMin,
    nextTaskId: remainingIds[0],
    nextTaskIds: remainingIds.length > 0 ? remainingIds : undefined,
    nextTaskTitle: nextTaskTitle || undefined,
    nextTaskCount: remainingIds.length,
    nextProjectId: remainingIds.length > 0 ? (firstTaskProj ?? input.cycle?.projectId) : input.cycle?.projectId,
    nextCustomLabel,
  }
}
