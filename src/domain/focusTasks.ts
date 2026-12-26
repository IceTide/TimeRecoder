import type { Task } from '../types'

const MAX_PARALLEL_FOCUS_TASKS = 16

export function normalizeTaskIds(
  taskIds?: readonly number[] | null,
  legacyTaskId?: number | null,
): number[] {
  const out: number[] = []
  const seen = new Set<number>()
  const push = (id: unknown) => {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return
    if (seen.has(id) || out.length >= MAX_PARALLEL_FOCUS_TASKS) return
    seen.add(id)
    out.push(id)
  }
  if (Array.isArray(taskIds)) {
    for (const id of taskIds) push(id)
  }
  if (out.length === 0 && legacyTaskId !== undefined && legacyTaskId !== null) {
    push(legacyTaskId)
  }
  return out
}

export function getLinkedTaskIds(
  record?: { taskId?: number; taskIds?: readonly number[] } | null,
): number[] {
  if (!record) return []
  return normalizeTaskIds(record.taskIds, record.taskId)
}

export function recordIncludesTask(
  record: { taskId?: number; taskIds?: readonly number[] } | null | undefined,
  taskId: number,
): boolean {
  return getLinkedTaskIds(record).includes(taskId)
}

export function removeTaskIdFromRecord<T extends { taskId?: number; taskIds?: number[] }>(
  record: T,
  removedId: number,
): T {
  const current = getLinkedTaskIds(record)
  if (!current.includes(removedId)) return record
  const next = current.filter((id) => id !== removedId)
  return {
    ...record,
    taskId: next[0],
    taskIds: next.length > 0 ? next : undefined,
  }
}

export function toggleTaskIdInList(current: readonly number[], taskId: number): number[] {
  const normalized = normalizeTaskIds(current)
  if (normalized.includes(taskId)) {
    return normalized.filter((id) => id !== taskId)
  }
  return normalizeTaskIds([...normalized, taskId])
}

export function resolveLinkedTasks(
  tasks: readonly Task[],
  taskIds: readonly number[],
): Task[] {
  if (taskIds.length === 0) return []
  const map = new Map<number, Task>()
  for (const t of tasks) {
    if (typeof t.id === 'number') map.set(t.id, t)
  }
  const out: Task[] = []
  for (const id of taskIds) {
    const t = map.get(id)
    if (t) out.push(t)
  }
  return out
}

export function resolveFocusProjectId(
  tasks: readonly Task[],
  taskIds: readonly number[],
  explicitProjectId?: number,
): number | undefined {
  if (explicitProjectId !== undefined) return explicitProjectId
  const linked = resolveLinkedTasks(tasks, taskIds)
  for (const t of linked) {
    if (t.projectId !== undefined) return t.projectId
  }
  return undefined
}

export function formatParallelTasksLabel(
  tasks: readonly Task[],
  taskIds: readonly number[],
  fallback = '自由专注',
): string {
  const linked = resolveLinkedTasks(tasks, taskIds)
  if (linked.length === 0) return fallback
  if (linked.length === 1) return linked[0].title
  return `${linked[0].title} 等 ${linked.length} 项`
}

export function formatParallelTasksJoined(
  tasks: readonly Task[],
  taskIds: readonly number[],
  separator = ' + ',
): string {
  const linked = resolveLinkedTasks(tasks, taskIds)
  return linked.map((t) => t.title).join(separator)
}
