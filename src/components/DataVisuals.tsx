import { splitDurationParts } from '../domain/time'

export function SplitDuration({
  sec,
  size = 24,
  className = '',
  accent = false,
}: {
  sec: number
  size?: number
  className?: string
  accent?: boolean
}) {
  const { hours, minutes, seconds } = splitDurationParts(sec)
  const unitSize = Math.max(12, Math.round(size * 0.5))

  return (
    <span className={`split-dur tabular ${accent ? 'accent' : ''} ${className}`} style={{ fontSize: size }}>
      {hours > 0 ? (
        <>
          <strong>{hours}</strong>
          <em style={{ fontSize: unitSize }}>h</em>
          {minutes > 0 && (
            <>
              <span className="split-gap" />
              <strong>{minutes}</strong>
              <em style={{ fontSize: unitSize }}>m</em>
            </>
          )}
        </>
      ) : minutes > 0 ? (
        <>
          <strong>{minutes}</strong>
          <em style={{ fontSize: unitSize }}>m</em>
        </>
      ) : (
        <>
          <strong>{seconds}</strong>
          <em style={{ fontSize: unitSize }}>s</em>
        </>
      )}
    </span>
  )
}

export function MiniRing({
  pct,
  size = 46,
  strokeWidth = 4.2,
  color = 'var(--accent)',
  label,
}: {
  pct: number
  size?: number
  strokeWidth?: number
  color?: string
  label?: string
}) {
  const r = (size - strokeWidth) / 2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, pct))
  const offset = c * (1 - clamped / 100)

  return (
    <div className="mini-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.12}
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={clamped > 0 ? offset : c}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          opacity={clamped > 0 ? 1 : 0}
          style={{ transition: 'stroke-dashoffset 0.35s ease, opacity 0.2s ease' }}
        />
      </svg>
      {label !== undefined && <span className="mini-ring-label tabular">{label}</span>}
    </div>
  )
}

export function MiniSparkBars({
  values,
  height = 30,
  color = 'var(--accent)',
}: {
  values: number[]
  height?: number
  color?: string
}) {
  const slice = values.slice(-7)
  const max = Math.max(1, ...slice)
  const peakIdx = slice.reduce((best, v, i, arr) => (v > arr[best] ? i : best), 0)

  return (
    <div className="spark-bars" style={{ height }} aria-hidden="true">
      {slice.map((v, i) => {
        const pct = v > 0 ? Math.max(18, Math.round((v / max) * 100)) : 10
        const isPeak = i === peakIdx && v > 0
        return (
          <span
            key={i}
            className={`spark-bar ${isPeak ? 'peak' : ''}`}
            style={{
              height: `${pct}%`,
              background: isPeak ? color : v > 0 ? 'var(--accent-soft)' : 'var(--surface-3)',
              borderColor: isPeak ? 'transparent' : v > 0 ? 'var(--accent-line)' : 'transparent',
            }}
          />
        )
      })}
    </div>
  )
}

export function StreakDots({
  days,
  labels = ['6前', '5前', '4前', '3前', '2前', '昨', '今'],
}: {
  days: boolean[]
  labels?: string[]
}) {
  return (
    <div className="streak-dots" aria-label="近 7 日专注打卡">
      {days.map((active, i) => (
        <span
          key={i}
          className={`streak-dot ${active ? 'on' : ''} ${i === days.length - 1 ? 'today' : ''}`}
          title={`${labels[i] ?? ''} · ${active ? '已专注' : '未记录'}`}
        />
      ))}
    </div>
  )
}
