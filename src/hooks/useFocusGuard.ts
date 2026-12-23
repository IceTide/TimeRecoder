import { useEffect, useRef } from 'react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { matchBlocked } from '../domain/focusGuard'
import { isSelfWindow } from '../domain/classify'
import { showToast } from '../store/useToastStore'

/**
 * 专注守护 Hook（全局挂载一次）：直接订阅 store.settings，
 * 设置变更立即生效；命中干扰关键词时提醒并递增 session.distractionCount。
 */
export function useFocusGuard() {
  const focusSessionId = useStore((s) => s.focus?.sessionId)
  const isRunning = useStore((s) => !!s.focus && s.focus.segmentStartAt !== null)
  const enabled = useStore((s) => s.settings.focusGuardEnabled)
  const intervalSec = useStore((s) => s.settings.focusGuardIntervalSec)
  const rules = useStore((s) => s.settings.focusGuardRules)
  const incrementDistraction = useStore((s) => s.incrementFocusDistraction)

  const lastAlertRef = useRef<{ keyword: string; at: number } | null>(null)

  useEffect(() => {
    if (window.electronAPI?.isTauri) return
    useUIStore.getState().setFocusGuardLastHit(null)
    lastAlertRef.current = null
  }, [focusSessionId])

  useEffect(() => {
    if (window.electronAPI?.isTauri) return
    if (!isRunning || !enabled) {
      if (!focusSessionId) useUIStore.getState().setFocusGuardLastHit(null)
      return
    }
    const activeRules = rules.filter((r) => r.enabled)
    if (!activeRules.length) return

    const timer = window.setInterval(() => {
      void (async () => {
        let raw = ''
        try {
          raw = (await window.electronAPI?.activeWindowInfo?.()) || ''
        } catch {
          return
        }
        const current = useStore.getState().focus
        if (!current || current.segmentStartAt === null) return

        let info: { app: string; title: string } = { app: '', title: '' }
        try {
          info = JSON.parse(raw) as { app: string; title: string }
        } catch {
          return
        }
        if (isSelfWindow(info.app, info.title)) return
        const hit = matchBlocked(info.app, info.title, activeRules)
        if (!hit) return

        const now = Date.now()
        const last = lastAlertRef.current
        if (last && last.keyword === hit.keyword && now - last.at < 30_000) return
        lastAlertRef.current = { keyword: hit.keyword, at: now }

        useUIStore.getState().setFocusGuardLastHit(hit.keyword)
        incrementDistraction()
        showToast(`专注守护：检测到「${hit.keyword}」，回到当前任务`, { variant: 'warning' })
        void window.electronAPI?.notify?.('专注守护', `检测到干扰：${hit.keyword}`)
      })()
    }, Math.max(2, intervalSec) * 1000)

    return () => window.clearInterval(timer)
  }, [focusSessionId, isRunning, enabled, intervalSec, rules, incrementDistraction])
}
