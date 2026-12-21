import { addDays, setHours, setMinutes, startOfDay } from 'date-fns'
import type { CalendarEvent, FocusSession, Project, Task, TimeEntry } from '../types'

export interface DemoDataset {
  projects: Project[]
  tasks: (Omit<Task, 'projectId'> & { projectIdx?: number })[]
  events: (CalendarEvent & { taskIdx?: number; projectIdx?: number })[]
  entries: (TimeEntry & { taskIdx?: number; projectIdx?: number })[]
  sessions: (FocusSession & { taskIdx?: number })[]
}

/**
 * 构建贴近真实知识工作者近 14 天的体验数据。
 * 仅在用户主动点击「载入体验数据」时注入，绝不静默覆盖或污染真实数据。
 */
export function buildDemoDataset(now = Date.now()): DemoDataset {
  const today = startOfDay(now)
  const at = (dayOffset: number, hour: number, minute = 0) =>
    setMinutes(setHours(addDays(today, dayOffset), hour), minute).getTime()

  const projects: Project[] = [
    { name: '产品研发', color: '#3F6FA2', description: 'TimeRecoder 核心架构与桌面体验升级', hourlyRate: 300, createdAt: at(-18, 9) },
    { name: '客户 A 咨询', color: '#4A8796', description: '设计系统评审与前端性能优化顾问', hourlyRate: 500, createdAt: at(-15, 10) },
    { name: '个人成长', color: '#3A7D54', description: '阅读、写作与系统设计练习', createdAt: at(-20, 8) },
  ]

  const tasks: (Omit<Task, 'projectId'> & { projectIdx?: number })[] = [
    {
      title: '完成专注工作台交互重构',
      projectIdx: 0, priority: 'high', status: 'doing', estimatedMin: 90,
      dueDate: at(0, 18), tags: ['前端', '核心'],
      subtasks: [
        { id: 'demo-s1', title: '拆解计时状态机与休息流程', done: true },
        { id: 'demo-s2', title: '接入正计时 Flowtime 模式', done: true },
        { id: 'demo-s3', title: '检查浅色模式对比度', done: false },
      ],
      createdAt: at(-3, 9),
    },
    {
      title: '准备客户 A 月度工时评审材料',
      projectIdx: 1, priority: 'high', status: 'todo', estimatedMin: 50,
      dueDate: at(0, 16), tags: ['报告', '评审'],
      createdAt: at(-2, 10),
    },
    {
      title: '编写核心领域层单元测试',
      projectIdx: 0, priority: 'medium', status: 'todo', estimatedMin: 60,
      dueDate: at(1, 17), tags: ['测试', '工程'],
      createdAt: at(-1, 14),
    },
    {
      title: '精读《Designing Data-Intensive Applications》第 5 章',
      projectIdx: 2, priority: 'medium', status: 'todo', estimatedMin: 45,
      dueDate: at(2, 21), tags: ['阅读'], recurrence: 'weekly',
      createdAt: at(-5, 20),
    },
    {
      title: '梳理客户 A 设计 Token 命名规范',
      projectIdx: 1, priority: 'medium', status: 'doing', estimatedMin: 60,
      dueDate: at(1, 15), tags: ['设计系统'],
      createdAt: at(-2, 11),
    },
    {
      title: '整理本周工作复盘笔记',
      projectIdx: 2, priority: 'low', status: 'todo', estimatedMin: 25,
      dueDate: at(0, 20), tags: ['复盘'], recurrence: 'daily',
      createdAt: at(-1, 8),
    },
    {
      title: '优化常驻窗口监测进程开销',
      projectIdx: 0, priority: 'high', status: 'done', estimatedMin: 50,
      dueDate: at(-1, 17), completedAt: at(-1, 16, 30), tags: ['Electron', '性能'],
      createdAt: at(-4, 9),
    },
    {
      title: '完成客户 A 首页 LCP 诊断报告',
      projectIdx: 1, priority: 'high', status: 'done', estimatedMin: 90,
      dueDate: at(-2, 18), completedAt: at(-2, 17, 10), tags: ['性能'],
      createdAt: at(-5, 10),
    },
  ]

  const events: (CalendarEvent & { taskIdx?: number; projectIdx?: number })[] = [
    { title: '深度开发：专注工作台', startAt: at(0, 9, 30), endAt: at(0, 11, 0), type: 'task', taskIdx: 0, projectIdx: 0 },
    { title: '客户 A 周中同步会', startAt: at(0, 14, 0), endAt: at(0, 15, 0), type: 'meeting', projectIdx: 1 },
    { title: '准备客户 A 工时评审', startAt: at(0, 15, 30), endAt: at(0, 16, 30), type: 'task', taskIdx: 1, projectIdx: 1 },
    { title: '午间散步休息', startAt: at(0, 12, 30), endAt: at(0, 13, 15), type: 'break' },
    { title: '阅读与复盘', startAt: at(0, 20, 0), endAt: at(0, 21, 0), type: 'personal', taskIdx: 5, projectIdx: 2 },
    { title: '单元测试补齐', startAt: at(1, 10, 0), endAt: at(1, 11, 30), type: 'task', taskIdx: 2, projectIdx: 0 },
    { title: '设计规范评审会', startAt: at(1, 15, 0), endAt: at(1, 16, 0), type: 'meeting', projectIdx: 1 },
  ]

  const entries: (TimeEntry & { taskIdx?: number; projectIdx?: number })[] = []
  const sessions: (FocusSession & { taskIdx?: number })[] = []

  // 生成过去 13 天 + 今天的真实节奏分布
  const pattern = [
    { day: -13, h: 9, min: 50, cat: 'focus' as const, proj: 0, task: 6, src: 'focus' as const, note: '架构拆解与文档' },
    { day: -12, h: 10, min: 65, cat: 'focus' as const, proj: 1, task: 7, src: 'focus' as const, note: '客户 A 指标排查' },
    { day: -11, h: 14, min: 45, cat: 'meeting' as const, proj: 1, src: 'manual' as const, note: '需求对齐会' },
    { day: -10, h: 9, min: 80, cat: 'focus' as const, proj: 0, src: 'focus' as const, note: '数据库迁移方案' },
    { day: -9, h: 10, min: 50, cat: 'focus' as const, proj: 2, task: 3, src: 'focus' as const, note: '阅读分布式系统章节' },
    { day: -8, h: 15, min: 35, cat: 'admin' as const, proj: 1, src: 'auto' as const, note: 'Outlook · 客户邮件回复', sourceApp: 'OUTLOOK', sourceTitle: '客户 A 项目沟通' },
    { day: -6, h: 9, min: 50, cat: 'focus' as const, proj: 0, src: 'focus' as const, note: 'IPC 接口重构' },
    { day: -6, h: 14, min: 50, cat: 'focus' as const, proj: 1, task: 7, src: 'focus' as const, note: '优化首屏资源加载' },
    { day: -5, h: 10, min: 75, cat: 'focus' as const, proj: 0, task: 6, src: 'focus' as const, note: '常驻监测器原型' },
    { day: -5, h: 16, min: 40, cat: 'learning' as const, proj: 2, src: 'auto' as const, note: 'Chrome · React 性能优化文档', sourceApp: 'chrome', sourceTitle: 'React Docs' },
    { day: -4, h: 9, min: 50, cat: 'focus' as const, proj: 1, task: 7, src: 'focus' as const, note: 'LCP 分析报告撰写' },
    { day: -4, h: 11, min: 30, cat: 'meeting' as const, proj: 1, src: 'manual' as const, note: '周会同步' },
    { day: -3, h: 10, min: 90, cat: 'focus' as const, proj: 0, task: 0, src: 'focus' as const, note: '双主题设计 Token 搭建' },
    { day: -3, h: 15, min: 45, cat: 'learning' as const, proj: 2, task: 3, src: 'focus' as const, note: 'DDIA 第五章笔记' },
    { day: -2, h: 9, min: 50, cat: 'focus' as const, proj: 1, task: 7, src: 'focus' as const, note: '交付最终诊断报告' },
    { day: -2, h: 14, min: 50, cat: 'focus' as const, proj: 0, task: 0, src: 'focus' as const, note: '重构侧边栏与命令面板' },
    { day: -1, h: 9, min: 60, cat: 'focus' as const, proj: 0, task: 6, src: 'focus' as const, note: '完成窗口监测重构' },
    { day: -1, h: 14, min: 50, cat: 'focus' as const, proj: 1, task: 4, src: 'focus' as const, note: '设计 Token 规范整理' },
    { day: -1, h: 16, min: 30, cat: 'admin' as const, proj: 1, src: 'manual' as const, note: '整理工时账单' },
    { day: 0, h: 9, min: 50, cat: 'focus' as const, proj: 0, task: 0, src: 'focus' as const, note: '完成 Focus 工作台状态流转' },
    { day: 0, h: 10, min: 25, cat: 'focus' as const, proj: 1, task: 1, src: 'focus' as const, note: '梳理客户报告数据维度' },
  ]

  for (const item of pattern) {
    const startAt = at(item.day, item.h)
    const durationSec = item.min * 60
    const endAt = startAt + durationSec * 1000
    entries.push({
      category: item.cat,
      startAt,
      endAt,
      durationSec,
      source: item.src,
      note: item.note,
      createdAt: endAt,
      sourceApp: item.sourceApp,
      sourceTitle: item.sourceTitle,
      projectIdx: item.proj,
      taskIdx: item.task,
    })
    if (item.src === 'focus') {
      sessions.push({
        plannedMin: item.min,
        startAt,
        endAt,
        pauseCount: item.min >= 60 ? 1 : 0,
        status: 'completed',
        mode: 'countdown',
        taskIdx: item.task,
        distractionCount: 0,
      })
    }
  }

  return {
    projects,
    tasks,
    events,
    entries,
    sessions,
  }
}
