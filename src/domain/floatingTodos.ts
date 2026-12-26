import type { FloatingTodoItem, Priority, Project, Task } from '../types'

export const FLOATING_TODO_LIMIT = 12

const PRIORITY_RANK: Record<Priority, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

export function selectFloatingTodos(
  tasks: Task[],
  projects: Project[],
  activeFocusTaskIds?: number | readonly number[] | null,
  limit = FLOATING_TODO_LIMIT,
): { items: FloatingTodoItem[]; totalCount: number } {
  const focusIdSet = new Set<number>()
  if (typeof activeFocusTaskIds === 'number') {
    focusIdSet.add(activeFocusTaskIds)
  } else if (Array.isArray(activeFocusTaskIds)) {
    for (const id of activeFocusTaskIds) {
      if (typeof id === 'number') focusIdSet.add(id)
    }
  }

  const projectMap = new Map<number, Project>()
  for (const p of projects) {
    if (typeof p.id === 'number') projectMap.set(p.id, p)
  }

  const unfinished = tasks.filter(
    (t): t is Task & { id: number } => typeof t.id === 'number' && t.status !== 'done',
  )

  unfinished.sort((a, b) => {
    const aFocus = focusIdSet.has(a.id) ? 0 : 1
    const bFocus = focusIdSet.has(b.id) ? 0 : 1
    if (aFocus !== bFocus) return aFocus - bFocus

    const aDoing = a.status === 'doing' ? 0 : 1
    const bDoing = b.status === 'doing' ? 0 : 1
    if (aDoing !== bDoing) return aDoing - bDoing

    const aPrio = PRIORITY_RANK[a.priority] ?? 1
    const bPrio = PRIORITY_RANK[b.priority] ?? 1
    if (aPrio !== bPrio) return aPrio - bPrio

    const aHasDue = typeof a.dueDate === 'number' && Number.isFinite(a.dueDate)
    const bHasDue = typeof b.dueDate === 'number' && Number.isFinite(b.dueDate)
    if (aHasDue !== bHasDue) return aHasDue ? -1 : 1
    if (aHasDue && bHasDue && a.dueDate! !== b.dueDate!) return a.dueDate! - b.dueDate!

    return a.id - b.id
  })

  const safeLimit = Math.max(0, Math.floor(limit))
  const items: FloatingTodoItem[] = unfinished.slice(0, safeLimit).map((t) => {
    const project = t.projectId !== undefined ? projectMap.get(t.projectId) : undefined
    return {
      id: t.id,
      title: t.title,
      priority: t.priority,
      status: t.status,
      projectId: t.projectId,
      projectName: project?.name,
      projectColor: project?.color,
      estimatedMin: t.estimatedMin,
      dueDate: t.dueDate,
      isFocusing: focusIdSet.has(t.id),
    }
  })

  return { items, totalCount: unfinished.length }
}

export function formatFloatingDueBadge(
  dueDate: number | undefined,
  now = Date.now(),
): { label: string; tone: 'overdue' | 'today' | 'soon' } | null {
  if (typeof dueDate !== 'number' || !Number.isFinite(dueDate)) return null
  const todayStart = new Date(now)
  todayStart.setHours(0, 0, 0, 0)
  const startMs = todayStart.getTime()
  const dayMs = 86_400_000

  if (dueDate < startMs) return { label: '已逾期', tone: 'overdue' }
  if (dueDate < startMs + dayMs) return { label: '今天', tone: 'today' }
  if (dueDate < startMs + 2 * dayMs) return { label: '明天', tone: 'soon' }
  return null
}
