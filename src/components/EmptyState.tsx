import type { LucideIcon } from 'lucide-react'

interface Props {
  icon: LucideIcon
  title: string
  hint: string
  actionLabel?: string
  onAction?: () => void
}

export default function EmptyState({ icon: Icon, title, hint, actionLabel, onAction }: Props) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={20} strokeWidth={1.7} />
      </div>
      <div className="empty-title">{title}</div>
      <div className="empty-hint">{hint}</div>
      {actionLabel && onAction && (
        <button className="btn subtle sm" style={{ marginTop: 4 }} onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}
