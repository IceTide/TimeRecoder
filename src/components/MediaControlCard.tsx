import { useEffect, useState } from 'react'
import {
  ChevronDown, Headphones, Music2, Pause, Play, RefreshCw, SkipBack, SkipForward,
} from 'lucide-react'
import { calcInterpolatedPosition, fmtMediaTime, formatMediaSubtitle } from '../domain/media'
import { useMediaControl } from '../hooks/useMediaControl'
import { useStore } from '../store/useStore'
import { showToast } from '../store/useToastStore'

export default function MediaControlCard({ embedded = false }: { embedded?: boolean }) {
  const autoPlay = useStore((s) => s.settings.autoPlayAmbientOnFocus)
  const updateSettings = useStore((s) => s.updateSettings)
  const { media, control } = useMediaControl()
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    setNowMs(Date.now())
    if (!media.hasSession || !media.playing || media.durationSec <= 0) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [media.hasSession, media.playing, media.durationSec, media.sampledAtMs, media.positionSec])

  const posSec = calcInterpolatedPosition(media, nowMs)
  const hasTimeline = media.hasSession && media.durationSec > 0
  const pct = hasTimeline ? Math.max(0, Math.min(100, (posSec / media.durationSec) * 100)) : 0
  const canSwitchSession = media.sessions.length > 1

  const statusLabel = !media.supported
    ? '仅桌面端'
    : !media.hasSession
      ? '待机'
      : media.playing
        ? '播放中'
        : '已暂停'

  const cycleSession = () => {
    if (!canSwitchSession) return
    const idx = media.sessions.findIndex((s) => s.id === media.sourceAppId)
    const next = media.sessions[(idx + 1) % media.sessions.length]
    if (!next) return
    void control('select-session', next.id)
    showToast(`已切换播放器：${next.appName}`)
  }

  const handleAction = (action: 'previous' | 'toggle' | 'next' | 'refresh') => {
    void control(action).then((ok) => {
      if (!ok && action !== 'refresh') {
        showToast('当前播放器暂不支持此控制指令', { variant: 'warning' })
      }
    })
  }

  const subtitle = formatMediaSubtitle(media.artist, media.album, media.sourceAppName)

  return (
    <div className={embedded ? 'inspector-section media-section' : 'card card-pad media-card'}>
      <div className="bento-card-head">
        <div className="bento-card-title-row">
          <span className="card-title">{media.hasSession ? '正在播放' : '媒体控制'}</span>
          {media.hasSession && (
            canSwitchSession ? (
              <button
                type="button"
                className="media-source-pill interactive"
                onClick={cycleSession}
                title={`点击切换播放器（共 ${media.sessions.length} 个活动会话）`}
              >
                <span className="truncate">{media.sourceAppName || '系统媒体'}</span>
                <ChevronDown size={11} strokeWidth={2} />
              </button>
            ) : (
              <span className="media-source-pill">
                <span className="truncate">{media.sourceAppName || '系统媒体'}</span>
              </span>
            )
          )}
        </div>
        <span className={`sound-status-tag ${media.playing ? 'playing' : ''}`}>
          {media.playing && (
            <span className="sound-wave on mini" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
          <span>{statusLabel}</span>
        </span>
      </div>

      {!media.supported ? (
        <div className="media-empty">
          <span className="bento-empty-icon" aria-hidden="true">
            <Headphones size={16} strokeWidth={1.6} />
          </span>
          <span className="bento-empty-title">仅桌面客户端支持系统媒体联动</span>
          <span className="media-empty-hint">使用 Windows 客户端可直控网易云、QQ音乐、Spotify 与浏览器音频</span>
        </div>
      ) : media.hasSession ? (
        <div className="media-body">
          <div className="media-track-row">
            <div className={`media-cover ${media.playing ? 'playing' : ''}`}>
              {media.thumbnail ? (
                <img src={media.thumbnail} alt="" draggable={false} />
              ) : (
                <Music2 size={20} strokeWidth={1.6} aria-hidden="true" />
              )}
            </div>
            <div className="media-meta">
              <div className="media-title truncate" title={media.title || '未知曲目'}>
                {media.title || '未知曲目'}
              </div>
              <div className="media-sub truncate" title={subtitle}>
                {subtitle}
              </div>
              {hasTimeline && (
                <div className="media-progress-row">
                  <div className="media-progress-bar" aria-hidden="true">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  <span className="media-time tabular">
                    {fmtMediaTime(posSec)} / {fmtMediaTime(media.durationSec)}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="media-transport" role="group" aria-label="系统媒体播放控制">
            <button
              type="button"
              className="media-ctrl-btn"
              disabled={!media.canPrevious}
              aria-label="上一首"
              title="上一首"
              onClick={() => handleAction('previous')}
            >
              <SkipBack size={14} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className={`media-ctrl-btn play ${media.playing ? 'playing' : ''}`}
              disabled={!media.canPlayPause}
              aria-label={media.playing ? '暂停播放' : '继续播放'}
              title={media.playing ? '暂停' : '播放'}
              onClick={() => handleAction('toggle')}
            >
              {media.playing ? (
                <Pause size={15} fill="currentColor" />
              ) : (
                <Play size={15} fill="currentColor" style={{ marginLeft: 1.5 }} />
              )}
            </button>
            <button
              type="button"
              className="media-ctrl-btn"
              disabled={!media.canNext}
              aria-label="下一首"
              title="下一首"
              onClick={() => handleAction('next')}
            >
              <SkipForward size={14} strokeWidth={1.8} />
            </button>
          </div>
        </div>
      ) : (
        <div className="media-empty">
          <span className="bento-empty-icon" aria-hidden="true">
            <Headphones size={16} strokeWidth={1.6} />
          </span>
          <span className="bento-empty-title">未检测到正在播放的媒体</span>
          <span className="media-empty-hint">打开网易云音乐、QQ音乐、Spotify 或浏览器音频即可联动</span>
          <button
            type="button"
            className="media-refresh-btn"
            onClick={() => handleAction('refresh')}
          >
            <RefreshCw size={11} strokeWidth={1.8} />
            <span>重新检测</span>
          </button>
        </div>
      )}

      <div className="sound-auto-row">
        <span title="开始专注时自动恢复当前暂停的系统音乐；若由专注自动恢复，结束专注时自动暂停">专注时自动联动播放</span>
        <button
          type="button"
          className={`switch ${autoPlay ? 'on' : ''}`}
          aria-label="专注时自动联动播放系统媒体"
          onClick={() => void updateSettings({ autoPlayAmbientOnFocus: !autoPlay })}
        >
          <span className="switch-knob" />
        </button>
      </div>
    </div>
  )
}
