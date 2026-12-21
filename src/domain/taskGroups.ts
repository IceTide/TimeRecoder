import type { Project, Task } from '../types'

export type SelectValue = string | number
export const FREE_FOCUS_VALUE = ''

export interface SelectOption {
  value: SelectValue
  label: string
  tags?: string[]
  estimatedMin?: number
  disabled?: boolean
}

export interface SelectGroup {
  key: string
  label: string
  color?: string
  options: SelectOption[]
}

function toOption(task: Task): SelectOption {
  return {
    value: task.id ?? FREE_FOCUS_VALUE,
    label: task.title,
    tags: task.tags && task.tags.length > 0 ? [...task.tags] : undefined,
    estimatedMin: task.estimatedMin,
  }
}

export function buildTaskOptionGroups(tasks: Task[], projects: Project[], query = ''): SelectGroup[] {
  const q = query.trim().toLowerCase()
  const groups: SelectGroup[] = []

  if (!q || '自由专注不关联任务'.includes(q)) {
    groups.push({
      key: 'free',
      label: '自由专注（不关联任务）',
      options: [{ value: FREE_FOCUS_VALUE, label: '自由专注（不关联任务）' }],
    })
  }

  const activeTasks = tasks.filter((task) => {
    if (task.status === 'done') return false
    if (!q) return true
    const inTitle = task.title.toLowerCase().includes(q)
    const inTags = (task.tags ?? []).some((t) => t.toLowerCase().includes(q))
    return inTitle || inTags
  })

  const projectIds = new Set<number>()
  for (const project of projects) {
    if (project.id === undefined) continue
    projectIds.add(project.id)
    const projMatch = q && project.name.toLowerCase().includes(q)
    const options = activeTasks
      .filter((task) => task.projectId === project.id || (projMatch && task.projectId === project.id))
      .map(toOption)
    if (options.length === 0) continue

    groups.push({
      key: `project:${project.id}`,
      label: project.name,
      color: project.color,
      options,
    })
  }

  const unassigned = activeTasks
    .filter((task) => typeof task.projectId !== 'number' || !projectIds.has(task.projectId))
    .map(toOption)
  if (unassigned.length > 0) {
    groups.push({ key: 'unassigned', label: '未分类', options: unassigned })
  }

  return groups
}
