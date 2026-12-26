import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildTaskOptionGroups, FREE_FOCUS_VALUE } from '../src/domain/taskGroups.ts'
import type { Project, Task } from '../src/types/index.ts'

const projects: Project[] = [
  { id: 1, name: '产品研发', color: '#4C7BAE', archived: false, createdAt: 1 },
  { id: 2, name: '客户咨询', color: '#508F6B', archived: false, createdAt: 2 },
]

const tasks: Task[] = [
  { id: 1, title: '低优常规任务', status: 'todo', priority: 'low', projectId: 1, createdAt: 1 },
  { id: 2, title: '高优截止较晚', status: 'todo', priority: 'high', projectId: 1, dueDate: 2000, createdAt: 2 },
  { id: 3, title: '高优截止更早', status: 'todo', priority: 'high', projectId: 1, dueDate: 1000, createdAt: 3 },
  { id: 4, title: '正在进行中的任务', status: 'doing', priority: 'medium', projectId: 1, createdAt: 4 },
  { id: 5, title: '已完成任务', status: 'done', priority: 'high', projectId: 1, createdAt: 5 },
  { id: 6, title: '评审PPT', status: 'todo', priority: 'medium', projectId: 2, tags: ['汇报'], createdAt: 6 },
  { id: 7, title: '未分类杂项', status: 'todo', priority: 'low', createdAt: 7 },
]

describe('taskGroups helpers', () => {
  it('excludes done tasks, hides free group label, and sorts doing -> priority -> dueDate', () => {
    const groups = buildTaskOptionGroups(tasks, projects)
    assert.equal(groups[0].key, 'free')
    assert.equal(groups[0].hideLabel, true)
    assert.equal(groups[0].options[0].value, FREE_FOCUS_VALUE)

    const prod = groups.find((g) => g.key === 'project:1')
    assert.ok(prod)
    assert.deepEqual(
      prod.options.map((o) => o.label),
      ['正在进行中的任务', '高优截止更早', '高优截止较晚', '低优常规任务'],
    )
    assert.equal(prod.options[0].status, 'doing')
    assert.equal(prod.options[1].priority, 'high')
  })

  it('matches tasks by project name, title, or tag when query is provided', () => {
    const byProject = buildTaskOptionGroups(tasks, projects, '客户咨询')
    assert.equal(byProject.length, 1)
    assert.equal(byProject[0].key, 'project:2')
    assert.deepEqual(byProject[0].options.map((o) => o.label), ['评审PPT'])

    const byTag = buildTaskOptionGroups(tasks, projects, '汇报')
    assert.equal(byTag.length, 1)
    assert.deepEqual(byTag[0].options.map((o) => o.label), ['评审PPT'])
  })
})
