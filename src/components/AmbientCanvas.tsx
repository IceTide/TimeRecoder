import { useEffect, useRef, useState } from 'react'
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

const FRAME_INTERVAL_MS = 33

export default function AmbientCanvas() {
  const theme = useStore((s) => s.settings.theme)
  const accent = useStore((s) => s.settings.accent)
  const enabled = useStore((s) => s.settings.enableParticles)
  const isFocusing = useStore((s) => !!s.focus && s.focus.segmentStartAt !== null)
  const isBreaking = useStore((s) => !!s.breakTimer)

  const [windowVisible, setWindowVisible] = useState(() => !document.hidden)
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document !== 'undefined' ? document.hasFocus() : true,
  )

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const focusRef = useRef(isFocusing)
  focusRef.current = isFocusing
  const isResizingRef = useRef(false)
  const isMovingRef = useRef(false)
  const onResizeSettledRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    let settleTimer = 0
    const onResize = () => {
      if (!isResizingRef.current) {
        isResizingRef.current = true
        document.documentElement.dataset.resizing = '1'
      }
      if (settleTimer) window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        isResizingRef.current = false
        delete document.documentElement.dataset.resizing
        onResizeSettledRef.current?.()
      }, 180)
    }
    const offSizeMove = window.electronAPI?.onWindowSizeMove?.((active) => {
      isMovingRef.current = active
      if (active) document.documentElement.dataset.moving = '1'
      else delete document.documentElement.dataset.moving
    })
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      if (settleTimer) window.clearTimeout(settleTimer)
      window.removeEventListener('resize', onResize)
      offSizeMove?.()
      isResizingRef.current = false
      isMovingRef.current = false
      delete document.documentElement.dataset.resizing
      delete document.documentElement.dataset.moving
    }
  }, [])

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

  useEffect(() => {
    if (windowVisible) delete document.documentElement.dataset.winHidden
    else document.documentElement.dataset.winHidden = '1'
    return () => {
      delete document.documentElement.dataset.winHidden
    }
  }, [windowVisible])

  const activeLoop = enabled && windowVisible && windowFocused

  // Global Linear / Raycast pointer spotlight border & specular sheen (--mx / --my)
  useEffect(() => {
    if (!activeLoop) return
    let activeEl: HTMLElement | null = null
    let pendingEvent: PointerEvent | null = null
    let raf = 0

    const flush = () => {
      raf = 0
      if (isResizingRef.current || isMovingRef.current) return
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
  }, [activeLoop])

  // Restrained Canvas 2D precision micro-dust (96 neutral particles, DPR=1, ~30fps, paused on hide/blur)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!enabled || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    if (!windowVisible) {
      // 最小化/隐藏至托盘时释放 GPU 画布纹理显存
      canvas.width = 0
      canvas.height = 0
      return
    }

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    let width = Math.max(1, window.innerWidth)
    let height = Math.max(1, window.innerHeight)

    const applyCanvasSize = (nextW: number, nextH: number) => {
      width = Math.max(1, nextW)
      height = Math.max(1, nextH)
      canvas.width = width
      canvas.height = height
      ctx.setTransform(1, 0, 0, 1, 0, 0)
    }
    applyCanvasSize(width, height)

    const isLight = theme === 'light'
    const neutralRgb = isLight ? '99, 99, 102' : '212, 212, 216'
    const shimmerRgb = isLight ? '156, 146, 132' : '201, 169, 120'
    const effectiveAccent = isBreaking ? 'emerald' : accent
    const accentRgb = (ACCENT_RGB[effectiveAccent] ?? ACCENT_RGB.indigo)[isLight ? 'light' : 'dark']

    const count = 96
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

    let rafId = 0
    let tick = 0
    let lastDrawAt = 0

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height)
      const speedFactor = focusRef.current ? 0.4 : 1
      tick += 0.014 * speedFactor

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

          const targetVx = Math.cos(flowAngle) * 0.22 * p.depth * speedFactor
          const targetVy = Math.sin(flowAngle) * 0.22 * p.depth * speedFactor

          if (mouse.active) {
            const dx = p.x - mouse.x
            const dy = p.y - mouse.y
            const dist = Math.hypot(dx, dy)
            if (dist < 160 && dist > 0.5) {
              nearFactor = 1 - dist / 160
              const ease = nearFactor * nearFactor
              const ux = dx / dist
              const uy = dy / dist
              const f = ease * 0.42 * p.depth
              p.vx += (ux * 0.78 - uy * 0.36) * f
              p.vy += (uy * 0.78 + ux * 0.36) * f
            }
          }

          p.vx += (targetVx - p.vx) * 0.08
          p.vy += (targetVy - p.vy) * 0.08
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

    const handleResizeSettled = () => {
      const prevW = width
      const prevH = height
      const nextW = Math.max(1, window.innerWidth)
      const nextH = Math.max(1, window.innerHeight)
      if (nextW === prevW && nextH === prevH) return
      const sx = nextW / Math.max(1, prevW)
      const sy = nextH / Math.max(1, prevH)
      for (const p of particles) {
        p.x *= sx
        p.y *= sy
      }
      applyCanvasSize(nextW, nextH)
      drawFrame()
    }
    onResizeSettledRef.current = handleResizeSettled

    drawFrame()
    if (!windowFocused || reduced) {
      return () => {
        if (onResizeSettledRef.current === handleResizeSettled) {
          onResizeSettledRef.current = null
        }
      }
    }

    const onMove = (e: PointerEvent) => {
      mouse.x = e.clientX
      mouse.y = e.clientY
      mouse.active = true
    }
    const onLeave = () => { mouse.active = false }

    const onDown = (e: PointerEvent) => {
      ripples.push({ x: e.clientX, y: e.clientY, life: 0, maxLife: 28, maxR: 138 })
      for (const p of particles) {
        const dx = p.x - e.clientX
        const dy = p.y - e.clientY
        const dist = Math.hypot(dx, dy)
        if (dist > 1 && dist < 160) {
          const impulse = (1 - dist / 160) * 1.9 * p.depth
          p.vx += (dx / dist) * impulse
          p.vy += (dy / dist) * impulse
        }
      }
    }

    const loop = (now: number) => {
      if (!isResizingRef.current && !isMovingRef.current && now - lastDrawAt >= FRAME_INTERVAL_MS) {
        lastDrawAt = now
        drawFrame()
      }
      rafId = window.requestAnimationFrame(loop)
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerleave', onLeave)
    window.addEventListener('pointerdown', onDown, { passive: true })
    rafId = window.requestAnimationFrame(loop)

    return () => {
      if (onResizeSettledRef.current === handleResizeSettled) {
        onResizeSettledRef.current = null
      }
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [enabled, theme, accent, isBreaking, windowVisible, windowFocused])

  const paused = !windowVisible || !windowFocused

  return (
    <div
      className={`ambient-stage ${enabled ? 'animated' : ''} ${isFocusing ? 'focusing' : ''} ${isBreaking ? 'breaking' : ''} ${paused ? 'paused' : ''}`}
      aria-hidden="true"
    >
      <img
        className={`ambient-wallpaper active ${theme === 'dark' ? 'dark' : ''}`}
        src={theme === 'light' ? daylightWallpaper : twilightWallpaper}
        alt=""
        decoding="async"
      />
      <div className="ambient-scrim" />
      <div className="wallpaper-grain" />
      {enabled && <canvas ref={canvasRef} className="ambient-canvas" />}
    </div>
  )
}
