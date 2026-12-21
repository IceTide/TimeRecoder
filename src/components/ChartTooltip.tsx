interface TooltipPayloadItem {
  name?: string
  value?: number | string
  color?: string
  payload?: { color?: string; fill?: string }
}

interface Props {
  active?: boolean
  label?: string
  payload?: TooltipPayloadItem[]
  valueFormatter?: (value: number | string) => string
}

export default function ChartTooltip({ active, label, payload, valueFormatter }: Props) {
  if (!active || !payload || !payload.length) return null
  return (
    <div className="chart-tooltip">
      {label && <div className="chart-tooltip-label">{label}</div>}
      {payload.map((entry, idx) => {
        const dotColor = entry.payload?.color || entry.color || 'var(--accent)'
        const val = entry.value ?? ''
        const text = valueFormatter ? valueFormatter(val) : String(val)
        return (
          <div className="chart-tooltip-row" key={idx}>
            <span className="chart-tooltip-dot" style={{ background: dotColor }} />
            <span className="chart-tooltip-name">{entry.name || '数值'}</span>
            <strong className="chart-tooltip-val">{text}</strong>
          </div>
        )
      })}
    </div>
  )
}
