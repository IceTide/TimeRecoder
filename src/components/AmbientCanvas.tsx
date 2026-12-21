import { useEffect, useRef } from 'react'
import daylightWallpaper from '../assets/wallpapers/daylight-horizon.jpg'
import twilightWallpaper from '../assets/wallpapers/twilight-horizon.jpg'
import { useStore } from '../store/useStore'

interface DustParticle {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  baseAlpha: number
  phase: number
  depth: number
}

interface Ripple {
  x: number
  y: number
  life: number
  maxLife: number
  maxR: number
}

const ACCENT_RGB: Record<string, { dark: string; light: string }> = {
  indigo: { dark: '116, 161, 206', light: '63, 111, 162' },
  mist: { dark: '143, 178, 212', light: '92, 131, 168' },
  cyan: { dark: '111, 170, 184', light: '61, 125, 140' },
  emerald: { dark: '110, 176, 138', light: '63, 125, 90' },
  amber: { dark: '201, 157, 103', light: '161, 115, 62' },
}

export default function AmbientCanvas() {
  const theme = useStore((s) => s.settings.theme)
  const accent = useStore((s) => s.settings.accent)
  const enabled = useStore((s) => s.settings.enableParticles)
  const isFocusing = useStore((s) => !!s.focus && s.focus.segmentStartAt !== null)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const focusRef = useRef(isFocusing)
  focusRef.current = isFocusing

  // Global Linear / Raycast pointer spotlight border & specular sheen (--mx / --my)
  useEffect(() => {
    if (!enabled) return
    let activeEl: HTMLElement | null = null
    let pendingEvent: PointerEvent | null = null
    let raf = 0

    const flush = () => {
      raf = 0
      const e = pendingEvent
      if (!e) return
      const target = (e.target as HTMLElement | null)?.closest?.(
        '.card, .spatial-bar, .spatial-popover',
      ) as HTMLElement | null
      if (activeEl && activeEl !== target) {
        activeEl.removeAttribute('data-lit')
      }
      if (target) {
        const rect = target.getBoundingClientRect()
        target.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`)
        target.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`)
        target.setAttribute('data-lit', '1')
        activeEl = target
      } else {
        activeEl = null
      }
    }

    const onMove = (e: PointerEvent) => {
      pendingEvent = e
      if (!raf) raf = window.requestAnimationFrame(flush)
    }

    const onLeave = () => {
      if (activeEl) {
        activeEl.removeAttribute('data-lit')
        activeEl = null
      }
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerleave', onLeave)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerleave', onLeave)
      if (activeEl) activeEl.removeAttribute('data-lit')
    }
  }, [enabled])

  // Restrained Canvas 2D precision micro-dust (120 neutral particles, blue tint near pointer)
  useEffect(() => {
    if (!enabled) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let width = window.innerWidth
    let height = window.innerHeight

    const resize = () => {
      width = window.innerWidth
      height = window.innerHeight
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()

    const isLight = theme === 'light'
    const neutralRgb = isLight ? '99, 99, 102' : '212, 212, 216'
    const shimmerRgb = isLight ? '156, 146, 132' : '201, 169, 120'
    const accentRgb = (ACCENT_RGB[accent] ?? ACCENT_RGB.indigo)[isLight ? 'light' : 'dark']

    const count = 160
    const particles: DustParticle[] = Array.from({ length: count }, (_, idx) => {
      const depth = 0.45 + Math.random() * 0.75
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        vx: 0,
        vy: 0,
        r: 0.7 + Math.pow(Math.random(), 2) * 0.75,
        baseAlpha: isLight ? 0.06 + Math.random() * 0.09 : 0.08 + Math.random() * 0.14,
        phase: idx * 0.37 + Math.random() * Math.PI * 2,
        depth,
      }
    })

    const ripples: Ripple[] = []
    const mouse = { x: -9999, y: -9999, active: false }

    const onMove = (e: PointerEvent) => {
      mouse.x = e.clientX
      mouse.y = e.clientY
      mouse.active = true
    }
    const onLeave = () => { mouse.active = false }

    const onDown = (e: PointerEvent) => {
      if (reduced) return
      ripples.push({ x: e.clientX, y: e.clientY, life: 0, maxLife: 48, maxR: 138 })
      for (const p of particles) {
        const dx = p.x - e.clientX
        const dy = p.y - e.clientY
        const dist = Math.hypot(dx, dy)
        if (dist > 1 && dist < 160) {
          const impulse = (1 - dist / 160) * 1.55 * p.depth
          p.vx += (dx / dist) * impulse
          p.vy += (dy / dist) * impulse
        }
      }
    }

    window.addEventListener('resize', resize)
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerleave', onLeave)
    window.addEventListener('pointerdown', onDown, { passive: true })

    let rafId = 0
    let tick = 0

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height)
      const speedFactor = focusRef.current ? 0.4 : 1
      tick += 0.007 * speedFactor

      const invW = 1 / Math.max(width, 1)
      const invH = 1 / Math.max(height, 1)

      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i]
        rp.life++
        const progress = rp.life / rp.maxLife
        if (progress >= 1) {
          ripples.splice(i, 1)
          continue
        }
        const eased = 1 - Math.pow(1 - progress, 3)
        const radius = rp.maxR * eased
        const alpha = (1 - progress) * (isLight ? 0.16 : 0.22)
        ctx.strokeStyle = `rgba(${accentRgb}, ${alpha.toFixed(3)})`
        ctx.lineWidth = 0.85
        ctx.beginPath()
        ctx.arc(rp.x, rp.y, radius, 0, Math.PI * 2)
        ctx.stroke()
      }

      for (let idx = 0; idx < particles.length; idx++) {
        const p = particles[idx]
        let nearFactor = 0
        if (!reduced) {
          const nx = p.x * invW - 0.5
          const ny = p.y * invH - 0.5
          const flowAngle = Math.sin(ny * 3.6 + tick * 0.85) * 1.2 + Math.cos(nx * 3.4 - tick * 0.7) * 1.1

          const targetVx = Math.cos(flowAngle) * 0.14 * p.depth * speedFactor
          const targetVy = Math.sin(flowAngle) * 0.14 * p.depth * speedFactor

          if (mouse.active) {
            const dx = p.x - mouse.x
            const dy = p.y - mouse.y
            const dist = Math.hypot(dx, dy)
            if (dist < 160 && dist > 0.5) {
              nearFactor = 1 - dist / 160
              const ease = nearFactor * nearFactor
              const ux = dx / dist
              const uy = dy / dist
              const f = ease * 0.30 * p.depth
              p.vx += (ux * 0.78 - uy * 0.36) * f
              p.vy += (uy * 0.78 + ux * 0.36) * f
            }
          }

          p.vx += (targetVx - p.vx) * 0.06
          p.vy += (targetVy - p.vy) * 0.06
          p.x += p.vx
          p.y += p.vy

          if (p.x < -10) p.x = width + 10
          else if (p.x > width + 10) p.x = -10
          if (p.y < -10) p.y = height + 10
          else if (p.y > height + 10) p.y = -10
        }

        const twinkle = 0.82 + 0.18 * Math.sin(tick * 2.0 + p.phase)
        const alpha = Math.min(
          isLight ? 0.28 : 0.46,
          p.baseAlpha * twinkle + nearFactor * (isLight ? 0.14 : 0.26),
        )
        const isTintDust = idx % 4 === 3
        const rgb = nearFactor > 0.22
          ? (isLight ? accentRgb : (isTintDust ? shimmerRgb : accentRgb))
          : (isTintDust ? shimmerRgb : neutralRgb)
        const rad = p.r * (1 + nearFactor * 0.25)

        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    const loop = () => {
      if (!document.hidden) drawFrame()
      if (!reduced) rafId = window.requestAnimationFrame(loop)
    }

    drawFrame()
    if (!reduced) rafId = window.requestAnimationFrame(loop)

    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [enabled, theme, accent])

  return (
    <div
      className={`ambient-stage ${enabled ? 'animated' : ''} ${isFocusing ? 'focusing' : ''}`}
      aria-hidden="true"
    >
      <img
        className={`ambient-wallpaper ${theme === 'light' ? 'active' : ''}`}
        src={daylightWallpaper}
        alt=""
        decoding="async"
      />
      <img
        className={`ambient-wallpaper dark ${theme === 'dark' ? 'active' : ''}`}
        src={twilightWallpaper}
        alt=""
        decoding="async"
      />
      <div className="ambient-scrim" />
      <div className="wallpaper-grain" />
      {enabled && <canvas ref={canvasRef} className="ambient-canvas" />}
    </div>
  )
}
