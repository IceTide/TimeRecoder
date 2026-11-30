import type { Project, Task } from '../types'

/** 分组下拉的值类型：number = taskId，'' = 自由专注 */
export type SelectValue = string | number

/** 自由专注的固定空值；对外 onChange 时统一归一为 undefined */
export const FREE_FOCUS_VALUE = ''

/** 下拉中的单个选项视图模型 */
export interface SelectOption {
  value: SelectValue
  label: string
  tags?: string[]
  disabled?: boolean
}

/** 下拉中的分组视图模型 */
export interface SelectGroup {
  key: string
  label: string
  color?: string
  options: SelectOption[]
}

/** 把 Task 转成下拉选项（纯函数，保持 store 中的原始顺序） */
function toOption(task: Task): SelectOption {
  return {
    value: task.id ?? FREE_FOCUS_VALUE,
    label: task.title,
    tags: task.tags && task.tags.length > 0 ? [...task.tags] : undefined,
  }
}

/**
 * 由 tasks / projects 派生分组下拉的视图模型。
 *
 * 规则：
 * 1. 首组恒为「自由专注（不关联任务）」；
 * 2. 仅纳入未完成的任务，按 projects 顺序生成项目组，空组不渲染；
 * 3. 无项目或项目已删除的任务归入末尾「未分类」；
 * 4. 不写入 store、不修改 Dexie schema，输入不变则输出稳定。
 */
export function buildTaskOptionGroups(tasks: Task[], projects: Project[]): SelectGroup[] {
  const groups: SelectGroup[] = [
    {
      key: 'free',
      label: '自由专注（不关联任务）',
      options: [{ value: FREE_FOCUS_VALUE, label: '自由专注（不关联任务）' }],
    },
  ]

  const activeTasks = tasks.filter((task) => task.status !== 'done')
  const projectIds = new Set<number>()
  for (const project of projects) {
    if (project.id === undefined) continue
    projectIds.add(project.id)

    const options = activeTasks
      .filter((task) => task.projectId === project.id)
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
