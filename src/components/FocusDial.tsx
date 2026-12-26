import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore'

interface Props {
  clockText: string
  subLabel: string
  progressPct: number
  statusLabel?: string
  statusTone?: 'accent' | 'live' | 'idle' | ''
  roundLabel?: string
  plannedLabel?: string
  startLabel?: string
  endLabel?: string
  diameter?: number
  isBreak?: boolean
  running?: boolean
}

interface OrbitDust {
  angle: number
  radiusOffset: number
  speed: number
  size: number
  alpha: number
  tone: 'platinum' | 'ice' | 'gold'
  pushX: number
  pushY: number
}

const ARC_PALETTES: Record<string, { dark: [string, string, string]; light: [string, string, string] }> = {
  indigo: { dark: ['#5B88B8', '#84AED6', '#BDD6EE'], light: ['#3F6FA2', '#6B94BF', '#2E5680'] },
  mist: { dark: ['#6E93B8', '#95B7D8', '#C6DCF0'], light: ['#5C83A8', '#87A9CA', '#456787'] },
  cyan: { dark: ['#5694A3', '#7FB6C4', '#B5D7E0'], light: ['#3D7D8C', '#6BA3B0', '#2E606B'] },
  emerald: { dark: ['#589974', '#80BA99', '#B6DCC6'], light: ['#3F7D5A', '#6AA382', '#2E5F43'] },
  amber: { dark: ['#B38854', '#CFA97A', '#E8D0B0'], light: ['#A1733E', '#C29968', '#7D572B'] },
}

const START_DEG = -90
const SWEEP_DEG = 360
const TICKS = 60

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = degToRad(deg)
  return [cx + Math.cos(rad) * r, cy + Math.sin(rad) * r]
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const sweep = endDeg - startDeg
  if (sweep <= 0.01) return ''
  const clampedEnd = sweep >= 359.9 ? startDeg + 359.9 : endDeg
  const [x1, y1] = polar(cx, cy, r, startDeg)
  const [x2, y2] = polar(cx, cy, r, clampedEnd)
  const large = clampedEnd - startDeg > 180 ? 1 : 0
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
}

export default function FocusDial({
  clockText,
  subLabel,
  progressPct,
  statusLabel,
  statusTone,
  roundLabel,
  plannedLabel,
  diameter,
  isBreak,
  running,
}: Props) {
  const gradId = useId().replace(/:/g, '')
  const theme = useStore((s) => s.settings.theme)
  const accent = useStore((s) => s.settings.accent)
  const enableParticles = useStore((s) => s.settings.enableParticles)

  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const runningRef = useRef(!!running)
  runningRef.current = !!running

  const [windowVisible, setWindowVisible] = useState(() => !document.hidden)
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document !== 'undefined' ? document.hasFocus() : true,
  )

  useEffect(() => {
    const syncVisibility = () => setWindowVisible(!document.hidden)
    const onFocus = () => setWindowFocused(true)
    const onBlur = () => setWindowFocused(false)
    document.addEventListener('visibilitychange', syncVisibility)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    const offElectronVis = window.electronAPI?.onWindowVisibility?.((vis) => {
      setWindowVisible(vis)
    })
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      offElectronVis?.()
    }
  }, [])

  const size = diameter ?? 292
  const cx = size / 2
  const cy = size / 2
  const ringR = size * 0.415
  const outerRimR = size * 0.466

  const clampedPct = Math.max(0, Math.min(100, progressPct))
  const isActiveArc = clampedPct > 0.08
  const endDeg = START_DEG + (clampedPct / 100) * SWEEP_DEG
  const isLight = theme === 'light'
  const paletteKey = isBreak ? 'emerald' : accent
  const [arcStart, arcMid, arcEnd] = (ARC_PALETTES[paletteKey] ?? ARC_PALETTES.indigo)[isLight ? 'light' : 'dark']

  // 28 orbital micro-dust particles drifting along the outer bezel (~30fps, paused when hidden/unfocused)
  useEffect(() => {
    if (!enableParticles) return
    const stage = stageRef.current
    const canvas = canvasRef.current
    if (!stage || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    if (!windowVisible) {
      canvas.width = 0
      canvas.height = 0
      return
    }

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const pad = 28
    const cSize = size + pad * 2
    const ocx = cSize / 2
    const ocy = cSize / 2
    const baseOrbit = outerRimR + 6

    canvas.width = Math.floor(cSize * dpr)
    canvas.height = Math.floor(cSize * dpr)
    canvas.style.width = `${cSize}px`
    canvas.style.height = `${cSize}px`
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const colors = isLight
      ? { platinum: '99, 99, 102', ice: isBreak ? '58, 125, 84' : '63, 111, 162', gold: '154, 120, 70' }
      : { platinum: '212, 212, 216', ice: isBreak ? '88, 168, 115' : '116, 161, 206', gold: '194, 164, 120' }

    const tones: OrbitDust['tone'][] = ['platinum', 'ice', 'platinum', 'gold']
    const particles: OrbitDust[] = Array.from({ length: 28 }, (_, i) => ({
      angle: (i / 28) * Math.PI * 2 + Math.random() * 0.14,
      radiusOffset: (Math.random() - 0.5) * 14,
      speed: (0.0044 + Math.random() * 0.005) * (i % 3 === 0 ? -1 : 1),
      size: 0.75 + Math.random() * 0.9,
      alpha: isLight ? 0.18 + Math.random() * 0.22 : 0.24 + Math.random() * 0.34,
      tone: tones[i % tones.length],
      pushX: 0,
      pushY: 0,
    }))

    const pointer = { x: -9999, y: -9999, active: false }
    let rafId = 0
    let lastDrawAt = 0

    const draw = () => {
      ctx.clearRect(0, 0, cSize, cSize)
      const speedMul = runningRef.current ? 1 : 0.45

      for (const p of particles) {
        if (!reduced) p.angle += p.speed * speedMul
        const r = baseOrbit + p.radiusOffset
        const bx = ocx + Math.cos(p.angle) * r
        const by = ocy + Math.sin(p.angle) * r

        let tx = 0
        let ty = 0
        let boost = 0
        if (!reduced && pointer.active) {
          const dx = bx - pointer.x
          const dy = by - pointer.y
          const dist = Math.hypot(dx, dy)
          if (dist < 88 && dist > 0.5) {
            const k = 1 - dist / 88
            tx = (dx / dist) * k * 14
            ty = (dy / dist) * k * 14
            boost = k * 0.38
          }
        }
        p.pushX += (tx - p.pushX) * 0.16
        p.pushY += (ty - p.pushY) * 0.16

        const a = Math.min(isLight ? 0.65 : 0.85, p.alpha + boost)
        ctx.fillStyle = `rgba(${colors[p.tone]}, ${a.toFixed(3)})`
        ctx.beginPath()
        ctx.arc(bx + p.pushX, by + p.pushY, p.size + boost * 0.9, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    draw()
    if (!windowFocused || reduced) return

    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      pointer.x = e.clientX - rect.left
      pointer.y = e.clientY - rect.top
      pointer.active = true
    }
    const onLeave = () => { pointer.active = false }

    const loop = (now: number) => {
      if (now - lastDrawAt >= 33) {
        lastDrawAt = now
        draw()
      }
      rafId = window.requestAnimationFrame(loop)
    }

    stage.addEventListener('pointermove', onMove, { passive: true })
    stage.addEventListener('pointerleave', onLeave)
    rafId = window.requestAnimationFrame(loop)

    return () => {
      window.cancelAnimationFrame(rafId)
      stage.removeEventListener('pointermove', onMove)
      stage.removeEventListener('pointerleave', onLeave)
    }
  }, [size, outerRimR, isLight, isBreak, enableParticles, windowVisible, windowFocused])

  const filledTicks = Math.floor((clampedPct / 100) * TICKS)
  const progD = isActiveArc ? arcPath(cx, cy, ringR, START_DEG, endDeg) : ''

  const tickNodes = useMemo(
    () => (
      <g>
        {Array.from({ length: TICKS }, (_, i) => {
          const deg = START_DEG + (i / TICKS) * SWEEP_DEG
          const cardinal = i % 15 === 0
          const major = i % 5 === 0
          const rOut = ringR - 8
          const rIn = cardinal ? rOut - 9.5 : major ? rOut - 6.5 : rOut - 3
          const [x1, y1] = polar(cx, cy, rIn, deg)
          const [x2, y2] = polar(cx, cy, rOut, deg)
          const lit = isActiveArc && i <= filledTicks
          const stroke = lit
            ? (i === filledTicks ? arcEnd : arcMid)
            : isLight
              ? cardinal ? 'rgba(0, 0, 0, 0.44)' : major ? 'rgba(0, 0, 0, 0.22)' : 'rgba(0, 0, 0, 0.08)'
              : cardinal ? 'rgba(255, 255, 255, 0.54)' : major ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.10)'
          return (
            <line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={stroke}
              strokeWidth={cardinal ? 1.75 : major ? 1.25 : 0.8}
              strokeLinecap="round"
            />
          )
        })}
      </g>
    ),
    [cx, cy, ringR, isLight, filledTicks, isActiveArc, arcMid, arcEnd],
  )

  const [beadX, beadY] = polar(cx, cy, ringR, isActiveArc ? endDeg : START_DEG)

  const parts = clockText.split(':')
  const isLongClock = parts.length >= 3
  const shortRound = roundLabel ? roundLabel.replace(/第\s*|\s*轮/g, '') : ''
  const eyebrowText = [statusLabel || (isBreak ? 'BREAK' : 'LIVE'), shortRound].filter(Boolean).join(' · ')
  const capBadgeText = plannedLabel || (isBreak ? 'BREAK' : 'FOCUS')

  return (
    <div
      ref={stageRef}
      data-mode="orbital-calibre"
      className={`calibre-stage ${isBreak ? 'break-mode' : ''} ${running ? 'running' : ''}`}
      style={{ width: size, height: size }}
    >
      {enableParticles && <canvas ref={canvasRef} className="calibre-canvas" aria-hidden="true" />}

      <div className="calibre-platter" aria-hidden="true" />

      <svg
        className="calibre-svg"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`calibre-arc-${gradId}`} x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" stopColor={arcStart} />
            <stop offset="62%" stopColor={arcMid} />
            <stop offset="100%" stopColor={arcEnd} />
          </linearGradient>
        </defs>

        {/* 极细外圈校准玻璃环 */}
        <circle
          cx={cx}
          cy={cy}
          r={outerRimR}
          fill="none"
          stroke={isLight ? 'rgba(0, 0, 0, 0.065)' : 'rgba(255, 255, 255, 0.08)'}
          strokeWidth={1}
        />

        {/* 60 道对称精密刻度（4 道四分主刻度 + 8 道小时刻度 + 48 道微刻度，从正 12 点起） */}
        {tickNodes}

        {/* 完整 360° 柔和表盘底轨 */}
        <circle
          cx={cx}
          cy={cy}
          r={ringR}
          fill="none"
          stroke={isLight ? 'rgba(0, 0, 0, 0.07)' : 'rgba(255, 255, 255, 0.08)'}
          strokeWidth={3}
        />

        {/* 渐变精密进度弧（从正 12 点顺时针展开） */}
        {progD && (
          <path
            d={progD}
            fill="none"
            stroke={`url(#calibre-arc-${gradId})`}
            strokeWidth={3.5}
            strokeLinecap="round"
            className="calibre-progress-arc"
          />
        )}

        {/* 基准点 / 进度端点微光宝石珠（待机时稳居正 12 点） */}
        <circle
          cx={beadX}
          cy={beadY}
          r={isActiveArc ? 7.5 : 6}
          fill={isActiveArc ? arcMid : arcStart}
          fillOpacity={isLight ? (isActiveArc ? 0.14 : 0.10) : (isActiveArc ? 0.18 : 0.12)}
        />
        <circle
          cx={beadX}
          cy={beadY}
          r={isActiveArc ? 3.8 : 3.2}
          fill={arcStart}
          stroke={isLight ? '#FFFFFF' : '#1C1C1E'}
          strokeWidth={1.3}
        />
      </svg>

      {/* 中央一体式精密制表排版 */}
      <div className="calibre-readout">
        <div className="calibre-eyebrow">
          <span className={`status-dot ${statusTone || (running ? 'accent' : '')}`} />
          <span className="tabular">{eyebrowText}</span>
        </div>

        <div className={`calibre-clock tabular ${isLongClock ? 'long' : ''}`}>
          {parts.map((seg, idx) => (
            <span key={idx} className="calibre-seg-wrap">
              {idx > 0 && <span className="calibre-colon">:</span>}
              <span className="calibre-seg main">{seg}</span>
            </span>
          ))}
        </div>

        <span className="calibre-hair-rule" aria-hidden="true" />

        <div className="calibre-meta-stack">
          <span className="calibre-sub tabular">{subLabel}</span>
          <span className="calibre-meta-line mono tabular">
            {Math.round(clampedPct)}% · {capBadgeText}
          </span>
        </div>
      </div>
    </div>
  )
}
