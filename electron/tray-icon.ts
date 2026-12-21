import { deflateSync } from 'zlib'

/** CRC32 校验（PNG chunk 需要） */
function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** 构造一个 PNG chunk */
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([length, typeBuf, data, crc])
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function blend(dst: [number, number, number, number], r: number, g: number, b: number, a: number): void {
  const srcA = clamp01(a)
  if (srcA <= 0) return
  const outA = srcA + dst[3] * (1 - srcA)
  if (outA <= 0) return
  dst[0] = (r * srcA + dst[0] * dst[3] * (1 - srcA)) / outA
  dst[1] = (g * srcA + dst[1] * dst[3] * (1 - srcA)) / outA
  dst[2] = (b * srcA + dst[2] * dst[3] * (1 - srcA)) / outA
  dst[3] = outA
}

function distToArc(
  px: number,
  py: number,
  cx: number,
  cy: number,
  r: number,
  startRad: number,
  endRad: number,
): { d: number; progress: number } {
  const dx = px - cx
  const dy = py - cy
  const dist = Math.hypot(dx, dy)
  let ang = Math.atan2(dy, dx)
  while (ang < startRad) ang += Math.PI * 2
  while (ang >= startRad + Math.PI * 2) ang -= Math.PI * 2
  const span = endRad - startRad
  if (ang <= endRad) {
    return { d: Math.abs(dist - r), progress: span > 0 ? (ang - startRad) / span : 0 }
  }
  const sx = cx + Math.cos(startRad) * r
  const sy = cy + Math.sin(startRad) * r
  const ex = cx + Math.cos(endRad) * r
  const ey = cy + Math.sin(endRad) * r
  const ds = Math.hypot(px - sx, py - sy)
  const de = Math.hypot(px - ex, py - ey)
  return ds <= de ? { d: ds, progress: 0 } : { d: de, progress: 1 }
}

/**
 * 纯代码生成抗锯齿系统托盘图标（深空钛曜 · 极简时间切环）：
 * 深色缎面钛金属圆角方标 + 铂白 230° 主切环 + 晴蓝 58° 焦点弧段；
 * active 为 true 时右上角叠加深色镂空边与 Apple Green (#34C759) 状态点。
 */
export function makeTrayIconDataURL(size = 32, active = false): string {
  const pixels = Buffer.alloc(size * size * 4)
  const cx = (size - 1) / 2
  const cy = (size - 1) / 2
  const half = size * 0.45
  const rCorner = size * 0.23
  const ringR = size * 0.275
  const arcWidth = Math.max(2.3, size * 0.108)

  const glowCx = cx + size * 0.16
  const glowCy = cy - size * 0.15
  const glowR = size * 0.36

  const orbitStart = (20 * Math.PI) / 180
  const orbitEnd = (250 * Math.PI) / 180
  const focusStart = (-74 * Math.PI) / 180
  const focusEnd = (-16 * Math.PI) / 180

  const dotCx = size * 0.82
  const dotCy = size * 0.18
  const dotR = size * 0.105
  const dotHaloR = dotR + Math.max(1.0, size * 0.036)

  const signedBoxDist = (x: number, y: number): number => {
    const qx = Math.abs(x - cx) - (half - rCorner)
    const qy = Math.abs(y - cy) - (half - rCorner)
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rCorner
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const col: [number, number, number, number] = [0, 0, 0, 0]
      const bd = signedBoxDist(x, y)

      // 1) 深空钛曜圆角底板 + 右上微弱蓝光反射 + 细亮玻璃边缘
      const bgAlpha = clamp01(0.5 - bd)
      if (bgAlpha > 0) {
        const normX = x / Math.max(1, size - 1)
        const normY = y / Math.max(1, size - 1)
        const t = clamp01(normX * 0.35 + normY * 0.65)
        const baseR = 46 - t * 30
        const baseG = 48 - t * 31
        const baseB = 55 - t * 34
        blend(col, baseR, baseG, baseB, bgAlpha)

        const gd = clamp01(Math.hypot(x - glowCx, y - glowCy) / glowR)
        const glowStrength = (1 - gd) * (1 - gd) * 0.28
        if (glowStrength > 0) {
          blend(col, 52, 152, 255, glowStrength * bgAlpha)
        }

        const rimAlpha = clamp01(1 - Math.abs(bd + 0.55) / 0.9) * bgAlpha
        if (rimAlpha > 0) {
          blend(col, 255, 255, 255, rimAlpha * (0.24 - normY * 0.15))
        }
      }

      // 2) 铂白 230° 主切环
      const orbit = distToArc(x, y, cx, cy, ringR, orbitStart, orbitEnd)
      const orbitAlpha = clamp01(arcWidth * 0.5 + 0.5 - orbit.d)
      if (orbitAlpha > 0) {
        const p = orbit.progress
        blend(col, 255 - p * 42, 255 - p * 36, 255 - p * 26, orbitAlpha)
      }

      // 3) 晴蓝 58° 焦点弧段（#86CEFF → #066BE0）
      const focus = distToArc(x, y, cx, cy, ringR, focusStart, focusEnd)
      const focusAlpha = clamp01(arcWidth * 0.5 + 0.5 - focus.d)
      if (focusAlpha > 0) {
        const p = focus.progress
        blend(col, 134 - p * 128, 206 - p * 99, 255 - p * 31, focusAlpha)
      }

      // 4) 专注态右上角 Apple Green 状态点 + 深色镂空边
      if (active) {
        const dd = Math.hypot(x - dotCx, y - dotCy)
        const haloAlpha = clamp01(dotHaloR + 0.5 - dd)
        if (haloAlpha > 0) blend(col, 20, 21, 25, haloAlpha)
        const dotAlpha = clamp01(dotR + 0.5 - dd)
        if (dotAlpha > 0) blend(col, 0x34, 0xc7, 0x59, dotAlpha)
      }

      const i = (y * size + x) * 4
      pixels[i] = Math.round(clamp01(col[0] / 255) * 255)
      pixels[i + 1] = Math.round(clamp01(col[1] / 255) * 255)
      pixels[i + 2] = Math.round(clamp01(col[2] / 255) * 255)
      pixels[i + 3] = Math.round(clamp01(col[3]) * 255)
    }
  }

  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])

  return `data:image/png;base64,${png.toString('base64')}`
}
