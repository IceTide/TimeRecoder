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

// ---------- Tauri 2 可迁移磁盘持久化镜像 ----------
let diskHydrated = false
let diskSyncSuspended = false
let diskSyncTimer = 0
let diskSyncChain: Promise<void> = Promise.resolve()

function hasTauriDiskStorage(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.electronAPI?.isTauri && window.electronAPI?.storageWriteDb)
  )
}

export async function flushDiskDbSync(): Promise<boolean> {
  if (!hasTauriDiskStorage() || diskSyncSuspended || !diskHydrated) return false
  if (diskSyncTimer) {
    window.clearTimeout(diskSyncTimer)
    diskSyncTimer = 0
  }
  let ok = false
  const run = async () => {
    const api = window.electronAPI
    if (!api?.storageWriteDb || diskSyncSuspended || !diskHydrated) return
    try {
      const payload = await exportBackup()
      await api.storageWriteDb(payload)
      ok = true
    } catch {
      // 写入失败时保留 IndexedDB 副本，下次操作继续重试
    }
  }
  diskSyncChain = diskSyncChain.then(run, run)
  await diskSyncChain
  return ok
}

function scheduleDiskDbSync(): void {
  if (!hasTauriDiskStorage() || diskSyncSuspended || !diskHydrated) return
  if (diskSyncTimer) window.clearTimeout(diskSyncTimer)
  diskSyncTimer = window.setTimeout(() => {
    diskSyncTimer = 0
    void flushDiskDbSync()
  }, 60)
}

export async function hydrateFromDiskDb(): Promise<{ hydratedFromDisk: boolean; diskReady: boolean }> {
  if (
    typeof window === 'undefined' ||
    !window.electronAPI?.isTauri ||
    !window.electronAPI?.storageReadDb
  ) {
    return { hydratedFromDisk: false, diskReady: false }
  }
  try {
    const raw = await window.electronAPI.storageReadDb()
    if (raw && validateBackup(raw)) {
      diskSyncSuspended = true
      try {
        await importBackup(raw)
      } finally {
        diskSyncSuspended = false
      }
      diskHydrated = true
      return { hydratedFromDisk: true, diskReady: true }
    }
  } catch {
    // 若磁盘文件异常则回退当前 IndexedDB 并尝试重新同步
  }
  diskHydrated = true
  const flushed = await flushDiskDbSync()
  return { hydratedFromDisk: false, diskReady: flushed }
}

// ---------- 项目 ----------
export const getProjects = () => db.projects.toArray()
export const addProject = async (p: Project) => {
  const res = await db.projects.add(p)
  scheduleDiskDbSync()
  return res
}
export const putProject = async (p: Project) => {
  const res = await db.projects.put(p)
  scheduleDiskDbSync()
  return res
}
export const updateProject = async (id: number, changes: Partial<Project>) => {
  const res = await db.projects.update(id, changes)
  scheduleDiskDbSync()
  return res
}
export const deleteProject = async (id: number) => {
  await db.transaction('rw', [db.projects, db.tasks, db.timeEntries, db.events], async () => {
    await db.tasks.where('projectId').equals(id).modify({ projectId: undefined })
    await db.timeEntries.where('projectId').equals(id).modify({ projectId: undefined })
    await db.events.where('projectId').equals(id).modify({ projectId: undefined })
    await db.projects.delete(id)
  })
  scheduleDiskDbSync()
}

// ---------- 任务 ----------
export const getTasks = () => db.tasks.toArray()
export const addTask = async (t: Task) => {
  const res = await db.tasks.add(t)
  scheduleDiskDbSync()
  return res
}
export const putTask = async (t: Task) => {
  const res = await db.tasks.put(t)
  scheduleDiskDbSync()
  return res
}
export const updateTask = async (id: number, changes: Partial<Task>) => {
  const res = await db.tasks.update(id, changes)
  scheduleDiskDbSync()
  return res
}
export const deleteTask = async (id: number) => {
  await db.transaction('rw', [db.tasks, db.timeEntries, db.focusSessions, db.events], async () => {
    await db.timeEntries.toCollection().modify((entry) => {
      const hasLegacy = entry.taskId === id
      const hasMulti = Array.isArray(entry.taskIds) && entry.taskIds.includes(id)
      if (!hasLegacy && !hasMulti) return
      const next = (Array.isArray(entry.taskIds) ? entry.taskIds : entry.taskId !== undefined ? [entry.taskId] : [])
        .filter((tid) => tid !== id)
      entry.taskId = next[0]
      entry.taskIds = next.length > 0 ? next : undefined
    })
    await db.focusSessions.toCollection().modify((ss) => {
      const hasLegacy = ss.taskId === id
      const hasMulti = Array.isArray(ss.taskIds) && ss.taskIds.includes(id)
      if (!hasLegacy && !hasMulti) return
      const next = (Array.isArray(ss.taskIds) ? ss.taskIds : ss.taskId !== undefined ? [ss.taskId] : [])
        .filter((tid) => tid !== id)
      ss.taskId = next[0]
      ss.taskIds = next.length > 0 ? next : undefined
    })
    await db.events.where('taskId').equals(id).modify({ taskId: undefined })
    await db.tasks.delete(id)
  })
  scheduleDiskDbSync()
}

// ---------- 时间条目 ----------
export const getEntries = () => db.timeEntries.toArray()
export const addEntry = async (e: TimeEntry) => {
  const res = await db.timeEntries.add(e)
  scheduleDiskDbSync()
  return res
}
export const putEntry = async (e: TimeEntry) => {
  const res = await db.timeEntries.put(e)
  scheduleDiskDbSync()
  return res
}
export const updateEntry = async (id: number, changes: Partial<TimeEntry>) => {
  const res = await db.timeEntries.update(id, changes)
  scheduleDiskDbSync()
  return res
}
export const deleteEntry = async (id: number) => {
  const res = await db.timeEntries.delete(id)
  scheduleDiskDbSync()
  return res
}

// ---------- 专注会话 ----------
export const getSessions = () => db.focusSessions.toArray()
export const addSession = async (s: FocusSession) => {
  const res = await db.focusSessions.add(s)
  scheduleDiskDbSync()
  return res
}
export const updateSession = async (id: number, changes: Partial<FocusSession>) => {
  const res = await db.focusSessions.update(id, changes)
  scheduleDiskDbSync()
  return res
}
export const deleteSession = async (id: number) => {
  const res = await db.focusSessions.delete(id)
  scheduleDiskDbSync()
  return res
}

// ---------- 日程 ----------
export const getEvents = () => db.events.toArray()
export const addEvent = async (e: CalendarEvent) => {
  const res = await db.events.add(e)
  scheduleDiskDbSync()
  return res
}
export const putEvent = async (e: CalendarEvent) => {
  const res = await db.events.put(e)
  scheduleDiskDbSync()
  return res
}
export const addEvents = async (events: CalendarEvent[]) => {
  const res = await db.events.bulkAdd(events, { allKeys: true })
  scheduleDiskDbSync()
  return res
}
export const updateEvent = async (id: number, changes: Partial<CalendarEvent>) => {
  const res = await db.events.update(id, changes)
  scheduleDiskDbSync()
  return res
}
export const deleteEvent = async (id: number) => {
  const res = await db.events.delete(id)
  scheduleDiskDbSync()
  return res
}

// ---------- 设置 ----------
export const getAllSettings = () => db.settings.toArray()
export const getSetting = async <T>(key: string, fallback: T): Promise<T> => {
  const row = await db.settings.get(key)
  return row ? (row.value as T) : fallback
}
export const setSetting = async (key: string, value: unknown) => {
  const res = await db.settings.put({ key, value })
  scheduleDiskDbSync()
  return res
}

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
  scheduleDiskDbSync()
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
  scheduleDiskDbSync()
}
