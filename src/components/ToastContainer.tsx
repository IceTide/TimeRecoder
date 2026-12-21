import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Info, X, AlertTriangle } from 'lucide-react'
import { useToastStore, type ToastItem } from '../store/useToastStore'

function ToastRow({ item }: { item: ToastItem }) {
  const dismiss = useToastStore((s) => s.dismiss)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (paused) return
    const timer = window.setTimeout(() => dismiss(item.id), item.durationMs)
    return () => window.clearTimeout(timer)
  }, [item.id, item.durationMs, dismiss, paused])

  const Icon =
    item.variant === 'success'
      ? CheckCircle2
      : item.variant === 'warning'
        ? AlertTriangle
        : item.variant === 'danger'
          ? AlertCircle
          : Info

  return (
    <div
      className={`toast-item ${item.variant}`}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <Icon size={16} className="toast-icon" style={{ flexShrink: 0 }} />
      <span className="toast-msg">{item.message}</span>
      {item.action && (
        <button
          className="toast-action"
          onClick={async () => {
            dismiss(item.id)
            await item.action?.onClick()
          }}
        >
          {item.action.label}
        </button>
      )}
      <button className="icon-btn sm" aria-label="关闭提示" onClick={() => dismiss(item.id)}>
        <X size={14} />
      </button>
    </div>
  )
}

export default function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts)
  if (!toasts.length) return null
  return (
    <div className="toast-stack" aria-label="系统提示">
      {toasts.map((item) => (
        <ToastRow key={item.id} item={item} />
      ))}
    </div>
  )
}
