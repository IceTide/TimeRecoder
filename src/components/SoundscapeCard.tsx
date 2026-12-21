import { useEffect, useState, type CSSProperties } from 'react'
import {
  CloudRain, Waves, Wind, Trees, Coffee, Radio, Play, Pause, Volume2, VolumeX,
  type LucideIcon,
} from 'lucide-react'
import { getSetting, setSetting } from '../db/database'
import { AMBIENT_SCENES, ambientEngine, type AmbientScene } from '../domain/ambientSound'
import { useStore } from '../store/useStore'
import { showToast } from '../store/useToastStore'

const SCENE_ICONS: Record<AmbientScene, LucideIcon> = {
  rain: CloudRain,
  waves: Waves,
  stream: Wind,
  forest: Trees,
  cafe: Coffee,
  white: Radio,
}

export default function SoundscapeCard({ embedded = false }: { embedded?: boolean }) {
  const autoPlay = useStore((s) => s.settings.autoPlayAmbientOnFocus)
  const updateSettings = useStore((s) => s.updateSettings)
  const [scene, setScene] = useState<AmbientScene>(ambientEngine.getLastScene())
  const [playing, setPlaying] = useState(ambientEngine.isPlaying())
  const [volume, setVolume] = useState(ambientEngine.getVolume())

  useEffect(() => {
    let alive = true
    Promise.all([
      getSetting<AmbientScene>('ambientScene', 'rain'),
      getSetting<number>('ambientVolume', 0.5),
    ]).then(([s, v]) => {
      if (!alive) return
      const valid = AMBIENT_SCENES.some((m) => m.id === s) ? s : 'rain'
      const vol = Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0.5))
      setScene(valid)
      setVolume(vol)
      ambientEngine.setVolume(vol)
      setPlaying(ambientEngine.isPlaying())
    })
    const off = ambientEngine.subscribe((isPlaying, current) => {
      if (!alive) return
      setPlaying(isPlaying)
      if (current) setScene(current)
    })
    return () => { alive = false; off() }
  }, [])

  const toggle = () => {
    try {
      if (playing) ambientEngine.stop()
      else ambientEngine.play(scene, volume)
    } catch {
      showToast('当前环境不支持音频播放', { variant: 'warning' })
    }
  }

  const chooseScene = (id: AmbientScene) => {
    setScene(id)
    void setSetting('ambientScene', id)
    if (playing) {
      try {
        ambientEngine.play(id, volume)
      } catch {
        showToast('切换环境音失败', { variant: 'warning' })
      }
    }
  }

  const changeVolume = (v: number) => {
    setVolume(v)
    ambientEngine.setVolume(v)
    void setSetting('ambientVolume', v)
  }

  const volumePct = Math.round(volume * 100)

  return (
    <div className={embedded ? 'inspector-section sound-section' : 'card card-pad sound-card'}>
      <div className="bento-card-head">
        <div className="bento-card-title-row">
          <span className="card-title">声景</span>
        </div>
        <span className={`sound-status-tag ${playing ? 'playing' : ''}`}>
          {playing && <span className="status-dot accent" style={{ width: 6, height: 6 }} />}
          <span>{playing ? '播放中' : '待机'}</span>
        </span>
      </div>

      <div className="scene-pill-grid">
        {AMBIENT_SCENES.map((m) => {
          const Icon = SCENE_ICONS[m.id]
          return (
            <button
              key={m.id}
              className={`scene-pill ${scene === m.id ? 'active' : ''}`}
              onClick={() => chooseScene(m.id)}
              title={m.hint}
            >
              <Icon size={13} strokeWidth={1.65} />
              <span>{m.label}</span>
            </button>
          )
        })}
      </div>

      <div className="sound-dock">
        <button className={`sound-play-btn ${playing ? 'playing' : ''}`} onClick={toggle} aria-label={playing ? '暂停声景' : '播放声景'}>
          {playing ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" style={{ marginLeft: 1.5 }} />}
        </button>
        <div className={`sound-wave ${playing ? 'on' : ''}`} aria-hidden="true">
          {[0, 1, 2, 3].map((i) => <i key={i} />)}
        </div>
        <div className="sound-vol">
          <button
            className="icon-btn sm"
            aria-label={volume === 0 ? '恢复音量' : '静音'}
            onClick={() => changeVolume(volume === 0 ? 0.5 : 0)}
          >
            {volume === 0 ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </button>
          <input
            type="range"
            min="0"
            max="100"
            value={volumePct}
            aria-label="音量"
            style={{ '--vol-pct': `${volumePct}%` } as CSSProperties}
            onChange={(e) => changeVolume(Number(e.target.value) / 100)}
          />
          <span className="tabular" style={{ fontSize: 11, width: 32, textAlign: 'right', color: 'var(--text-faint)' }}>{volumePct}%</span>
        </div>
      </div>

      <div className="sound-auto-row">
        <span>专注时自动播放</span>
        <button
          className={`switch ${autoPlay ? 'on' : ''}`}
          aria-label="专注自动播放声景"
          onClick={() => void updateSettings({ autoPlayAmbientOnFocus: !autoPlay })}
        >
          <span className="switch-knob" />
        </button>
      </div>
    </div>
  )
}
