import type { Project, Task } from '../types'

export type SelectValue = string | number
export const FREE_FOCUS_VALUE = ''

export interface SelectOption {
  value: SelectValue
  label: string
  tags?: string[]
  estimatedMin?: number
  priority?: Task['priority']
  status?: Task['status']
  dueDate?: number
  disabled?: boolean
}

export interface SelectGroup {
  key: string
  label: string
  color?: string
  hideLabel?: boolean
  options: SelectOption[]
}

const PRIO_RANK: Record<Task['priority'], number> = { high: 0, medium: 1, low: 2 }

function sortOpenTasks(a: Task, b: Task): number {
  const aDoing = a.status === 'doing' ? 0 : 1
  const bDoing = b.status === 'doing' ? 0 : 1
  if (aDoing !== bDoing) return aDoing - bDoing
  const prioDiff = (PRIO_RANK[a.priority] ?? 1) - (PRIO_RANK[b.priority] ?? 1)
  if (prioDiff !== 0) return prioDiff
  const aDue = a.dueDate ?? Number.POSITIVE_INFINITY
  const bDue = b.dueDate ?? Number.POSITIVE_INFINITY
  if (aDue !== bDue) return aDue - bDue
  return (a.id ?? 0) - (b.id ?? 0)
}

function toOption(task: Task): SelectOption {
  return {
    value: task.id ?? FREE_FOCUS_VALUE,
    label: task.title,
    tags: task.tags && task.tags.length > 0 ? [...task.tags] : undefined,
    estimatedMin: task.estimatedMin,
    priority: task.priority,
    status: task.status,
    dueDate: task.dueDate,
  }
}

function matchesTaskQuery(task: Task, q: string): boolean {
  if (!q) return true
  if (task.title.toLowerCase().includes(q)) return true
  return (task.tags ?? []).some((t) => t.toLowerCase().includes(q))
}

export function buildTaskOptionGroups(tasks: Task[], projects: Project[], query = ''): SelectGroup[] {
  const q = query.trim().toLowerCase()
  const groups: SelectGroup[] = []

  if (!q || '自由专注不关联任务'.includes(q)) {
    groups.push({
      key: 'free',
      label: '自由专注（不关联任务）',
      hideLabel: true,
      options: [{ value: FREE_FOCUS_VALUE, label: '自由专注（不关联任务）' }],
    })
  }

  const openTasks = tasks.filter((task) => task.status !== 'done').sort(sortOpenTasks)

  const projectIds = new Set<number>()
  for (const project of projects) {
    if (project.id === undefined) continue
    projectIds.add(project.id)
    const projMatch = Boolean(q && project.name.toLowerCase().includes(q))
    const options = openTasks
      .filter((task) => task.projectId === project.id && (projMatch || matchesTaskQuery(task, q)))
      .map(toOption)
    if (options.length === 0) continue

    groups.push({
      key: `project:${project.id}`,
      label: project.name,
      color: project.color,
      options,
    })
  }

  const unassignedMatch = Boolean(q && '未分类'.includes(q))
  const unassigned = openTasks
    .filter((task) => (typeof task.projectId !== 'number' || !projectIds.has(task.projectId)) && (unassignedMatch || matchesTaskQuery(task, q)))
    .map(toOption)
  if (unassigned.length > 0) {
    groups.push({ key: 'unassigned', label: '未分类', options: unassigned })
  }

  return groups
}
