import Dexie, { type Table } from 'dexie'
import { AUTO_STORAGE_KEY, FOCUS_STORAGE_KEY } from '../domain/storageKeys'
import type {
  CalendarEvent,
  FocusSession,
  Project,
  Setting,
  Task,
  TimeEntry,
} from '../types'

class TimeRecoderDB extends Dexie {
  projects!: Table<Project, number>
  tasks!: Table<Task, number>
  timeEntries!: Table<TimeEntry, number>
  focusSessions!: Table<FocusSession, number>
  events!: Table<CalendarEvent, number>
  settings!: Table<Setting, string>

  constructor() {
    super('TimeRecoder')
    // 保留 v1 结构完全不变，确保旧用户升级零迁移风险
    this.version(1).stores({
      projects: '++id, name, createdAt',
      tasks: '++id, title, projectId, status, priority, dueDate, createdAt',
      timeEntries: '++id, taskId, projectId, category, startAt, endAt, source',
      focusSessions: '++id, taskId, startAt, endAt, status',
      events: '++id, startAt, endAt, type, taskId',
      settings: 'key',
    })
    // v2 增加 events.projectId 索引与 tasks.completedAt 索引（所有新字段均为可选）
    this.version(2).stores({
      projects: '++id, name, createdAt',
      tasks: '++id, title, projectId, status, priority, dueDate, createdAt, completedAt',
      timeEntries: '++id, taskId, projectId, category, startAt, endAt, source',
      focusSessions: '++id, taskId, startAt, endAt, status',
      events: '++id, startAt, endAt, type, taskId, projectId',
      settings: 'key',
    })
  }
}

export const db = new TimeRecoderDB()

// ---------- 项目 ----------
export const getProjects = () => db.projects.toArray()
export const addProject = (p: Project) => db.projects.add(p)
export const putProject = (p: Project) => db.projects.put(p)
export const updateProject = (id: number, changes: Partial<Project>) =>
  db.projects.update(id, changes)
export const deleteProject = async (id: number) => {
  await db.transaction('rw', [db.projects, db.tasks, db.timeEntries, db.events], async () => {
    await db.tasks.where('projectId').equals(id).modify({ projectId: undefined })
    await db.timeEntries.where('projectId').equals(id).modify({ projectId: undefined })
    await db.events.where('projectId').equals(id).modify({ projectId: undefined })
    await db.projects.delete(id)
  })
}

// ---------- 任务 ----------
export const getTasks = () => db.tasks.toArray()
export const addTask = (t: Task) => db.tasks.add(t)
export const putTask = (t: Task) => db.tasks.put(t)
export const updateTask = (id: number, changes: Partial<Task>) => db.tasks.update(id, changes)
export const deleteTask = async (id: number) => {
  await db.transaction('rw', [db.tasks, db.timeEntries, db.focusSessions, db.events], async () => {
    await db.timeEntries.where('taskId').equals(id).modify({ taskId: undefined })
    await db.focusSessions.where('taskId').equals(id).modify({ taskId: undefined })
    await db.events.where('taskId').equals(id).modify({ taskId: undefined })
    await db.tasks.delete(id)
  })
}

// ---------- 时间条目 ----------
export const getEntries = () => db.timeEntries.toArray()
export const addEntry = (e: TimeEntry) => db.timeEntries.add(e)
export const putEntry = (e: TimeEntry) => db.timeEntries.put(e)
export const updateEntry = (id: number, changes: Partial<TimeEntry>) =>
  db.timeEntries.update(id, changes)
export const deleteEntry = (id: number) => db.timeEntries.delete(id)

// ---------- 专注会话 ----------
export const getSessions = () => db.focusSessions.toArray()
export const addSession = (s: FocusSession) => db.focusSessions.add(s)
export const updateSession = (id: number, changes: Partial<FocusSession>) =>
  db.focusSessions.update(id, changes)
export const deleteSession = (id: number) => db.focusSessions.delete(id)

// ---------- 日程 ----------
export const getEvents = () => db.events.toArray()
export const addEvent = (e: CalendarEvent) => db.events.add(e)
export const putEvent = (e: CalendarEvent) => db.events.put(e)
export const addEvents = (events: CalendarEvent[]) => db.events.bulkAdd(events, { allKeys: true })
export const updateEvent = (id: number, changes: Partial<CalendarEvent>) =>
  db.events.update(id, changes)
export const deleteEvent = (id: number) => db.events.delete(id)

// ---------- 设置 ----------
export const getAllSettings = () => db.settings.toArray()
export const getSetting = async <T>(key: string, fallback: T): Promise<T> => {
  const row = await db.settings.get(key)
  return row ? (row.value as T) : fallback
}
export const setSetting = (key: string, value: unknown) =>
  db.settings.put({ key, value })

export async function clearAllData(): Promise<void> {
  await db.transaction(
    'rw',
    [db.projects, db.tasks, db.timeEntries, db.focusSessions, db.events, db.settings],
    async () => {
      await Promise.all([
        db.projects.clear(),
        db.tasks.clear(),
        db.timeEntries.clear(),
        db.focusSessions.clear(),
        db.events.clear(),
        db.settings.clear(),
      ])
    },
  )
  try {
    localStorage.removeItem(AUTO_STORAGE_KEY)
    localStorage.removeItem(FOCUS_STORAGE_KEY)
  } catch {
    // 忽略隐私模式下 localStorage 限制
  }
}

// ---------- 备份 / 恢复（兼容 v1 与 v2） ----------
export interface BackupPayload {
  version: 1 | 2
  exportedAt: number
  projects: Project[]
  tasks: Task[]
  timeEntries: TimeEntry[]
  focusSessions: FocusSession[]
  events: CalendarEvent[]
  settings: Setting[]
  runtime?: {
    autoSegment: unknown
    focusState: unknown
  }
}

function readRuntime() {
  const read = (key: string) => {
    try {
      const raw = localStorage.getItem(key)
      return raw ? (JSON.parse(raw) as unknown) : null
    } catch {
      return null
    }
  }
  return {
    autoSegment: read(AUTO_STORAGE_KEY),
    focusState: read(FOCUS_STORAGE_KEY),
  }
}

export async function exportBackup(): Promise<BackupPayload> {
  const [projects, tasks, timeEntries, focusSessions, events, settings] = await Promise.all([
    db.projects.toArray(),
    db.tasks.toArray(),
    db.timeEntries.toArray(),
    db.focusSessions.toArray(),
    db.events.toArray(),
    db.settings.toArray(),
  ])
  return {
    version: 2,
    exportedAt: Date.now(),
    projects,
    tasks,
    timeEntries,
    focusSessions,
    events,
    settings,
    runtime: readRuntime(),
  }
}

/** 校验备份文件结构：同时支持 v1 和 v2，拦截非法时间数值 */
export function validateBackup(data: unknown): data is BackupPayload {
  if (!data || typeof data !== 'object') return false
  const d = data as Record<string, unknown>
  if (d.version !== 1 && d.version !== 2) return false
  if (
    !['projects', 'tasks', 'timeEntries', 'focusSessions', 'events', 'settings'].every((key) =>
      Array.isArray(d[key]),
    )
  ) {
    return false
  }
  return (d.timeEntries as unknown[]).every((row) => {
    if (!row || typeof row !== 'object') return false
    const e = row as Partial<TimeEntry>
    return (
      typeof e.startAt === 'number' &&
      Number.isFinite(e.startAt) &&
      typeof e.endAt === 'number' &&
      Number.isFinite(e.endAt) &&
      typeof e.durationSec === 'number' &&
      Number.isFinite(e.durationSec) &&
      e.durationSec >= 0
    )
  })
}

export async function importBackup(data: unknown): Promise<void> {
  if (!validateBackup(data)) throw new Error('Invalid backup file')
  await db.transaction(
    'rw',
    [db.projects, db.tasks, db.timeEntries, db.focusSessions, db.events, db.settings],
    async () => {
      await Promise.all([
        db.projects.clear(),
        db.tasks.clear(),
        db.timeEntries.clear(),
        db.focusSessions.clear(),
        db.events.clear(),
        db.settings.clear(),
      ])
      await Promise.all([
        data.projects.length ? db.projects.bulkAdd(data.projects) : Promise.resolve(),
        data.tasks.length ? db.tasks.bulkAdd(data.tasks) : Promise.resolve(),
        data.timeEntries.length ? db.timeEntries.bulkAdd(data.timeEntries) : Promise.resolve(),
        data.focusSessions.length ? db.focusSessions.bulkAdd(data.focusSessions) : Promise.resolve(),
        data.events.length ? db.events.bulkAdd(data.events) : Promise.resolve(),
        data.settings.length ? db.settings.bulkAdd(data.settings) : Promise.resolve(),
      ])
    },
  )
  try {
    localStorage.removeItem(AUTO_STORAGE_KEY)
    localStorage.removeItem(FOCUS_STORAGE_KEY)
  } catch {
    // 忽略隐私模式限制
  }
}
