import { useCallback, useEffect, useRef } from 'react'
import { getSetting, setSetting } from '../db/database'
import { useStore } from '../store/useStore'
import { dailyNoteFileName, hasAnyData, renderDailyLog } from '../domain/obsidianLog'
import type { ObsidianConfig } from '../types'

export const OBSIDIAN_LAST_WRITE_KEY = 'obsidianLogLastWrite'

interface Result {
  ok: boolean
  message: string
}

function useObsidianCore() {
  const performWrite = useCallback(async (config: ObsidianConfig, now: Date): Promise<Result> => {
    if (!config.folder) return { ok: false, message: '请先选择 Obsidian 日志文件夹' }
    const api = window.electronAPI
    if (!api?.writeDailyNote) {
      return { ok: false, message: '当前环境不支持写入本地文件（请在桌面应用中运行）' }
    }

    const { entries, tasks, sessions } = useStore.getState()
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(now); dayEnd.setHours(23, 59, 59, 999)
    const dayEntries = entries.filter((e) => e.startAt >= dayStart.getTime() && e.startAt <= dayEnd.getTime())
    const doneSessions = sessions.filter((s) => {
      if (s.status !== 'completed' || !s.endAt) return false
      return s.endAt >= dayStart.getTime() && s.endAt <= dayEnd.getTime()
    }).length

    if (!hasAnyData(dayEntries, doneSessions, tasks, now.getTime())) {
      return { ok: false, message: '今天还没有可记录的数据' }
    }

    const fileName = dailyNoteFileName(now.getTime())
    const content = renderDailyLog({
      dayEntries,
      sessions: doneSessions,
      tasks,
      template: config.template,
      at: now.getTime(),
    })

    try {
      await api.writeDailyNote(config.folder, fileName, content)
      await setSetting(OBSIDIAN_LAST_WRITE_KEY, fileName)
      return { ok: true, message: `已写入 ${fileName}` }
    } catch (error) {
      return { ok: false, message: `写入失败：${error instanceof Error ? error.message : '未知错误'}` }
    }
  }, [])

  return { performWrite }
}

export function useObsidianLog() {
  const { performWrite } = useObsidianCore()
  const writeNow = useCallback(
    async (override?: ObsidianConfig): Promise<Result> => {
      const config = override ?? useStore.getState().settings.obsidianConfig
      return performWrite(config, new Date())
    },
    [performWrite],
  )
  return { writeNow }
}

export function useObsidianAutoWrite() {
  const loaded = useStore((s) => s.loaded)
  const { performWrite } = useObsidianCore()
  const lastCheckRef = useRef(0)

  useEffect(() => {
    if (!loaded) return
    let alive = true
    const check = async () => {
      if (!alive) return
      const now = new Date()
      if (now.getTime() - lastCheckRef.current < 55_000) return
      lastCheckRef.current = now.getTime()

      try {
        const config = useStore.getState().settings.obsidianConfig
        if (!config.enabled || !config.folder) return
        const [h, m] = config.writeTime.split(':').map(Number)
        if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return

        const todayFile = dailyNoteFileName(now.getTime())
        const lastFile = await getSetting<string>(OBSIDIAN_LAST_WRITE_KEY, '')
        if (lastFile === todayFile) return

        await performWrite(config, now)
      } catch {
        // 自动写入静默失败
      }
    }
    void check()
    const timer = window.setInterval(() => { void check() }, 60_000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [loaded, performWrite])
}
