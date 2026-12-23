import { useCallback, useEffect, useState } from 'react'
import { EMPTY_MEDIA_STATE } from '../domain/media'
import type { MediaControlAction, MediaStatePayload } from '../types'

let cachedMediaState: MediaStatePayload | null = null

export function useMediaControl() {
  const isTauri = Boolean(typeof window !== 'undefined' && window.electronAPI?.isTauri)
  const [media, setMedia] = useState<MediaStatePayload>(
    () => cachedMediaState ?? { ...EMPTY_MEDIA_STATE, supported: isTauri },
  )

  useEffect(() => {
    const api = window.electronAPI
    if (!api?.mediaGetState || !api.onMediaState) {
      const next: MediaStatePayload = { ...EMPTY_MEDIA_STATE, supported: false }
      cachedMediaState = next
      setMedia(next)
      return
    }
    let alive = true
    const apply = (next: MediaStatePayload) => {
      cachedMediaState = next
      if (alive) setMedia(next)
    }
    const off = api.onMediaState(apply)
    void api
      .mediaGetState()
      .then((snap) => {
        if (snap) apply(snap)
      })
      .catch(() => {
        // ignore transient IPC error
      })
    return () => {
      alive = false
      off()
    }
  }, [])

  const control = useCallback(async (action: MediaControlAction, appId?: string): Promise<boolean> => {
    const api = window.electronAPI
    if (!api?.mediaControl) return false
    try {
      return await api.mediaControl(action, appId)
    } catch {
      return false
    }
  }, [])

  return { media, control }
}
