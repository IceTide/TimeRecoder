import { create } from 'zustand'

export type ToastVariant = 'info' | 'success' | 'warning' | 'danger'

export interface ToastAction {
  label: string
  onClick: () => void | Promise<void>
}

export interface ToastItem {
  id: string
  message: string
  variant: ToastVariant
  action?: ToastAction
  durationMs: number
}

interface ToastOptions {
  variant?: ToastVariant
  action?: ToastAction
  durationMs?: number
}

interface ToastStore {
  toasts: ToastItem[]
  show: (message: string, options?: ToastOptions) => string
  dismiss: (id: string) => void
  clear: () => void
}

let seq = 0

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  show: (message, options = {}) => {
    const id = `toast-${Date.now()}-${++seq}`
    const item: ToastItem = {
      id,
      message,
      variant: options.variant ?? 'info',
      action: options.action,
      durationMs: options.durationMs ?? (options.action ? 5200 : 3200),
    }
    set((s) => ({ toasts: [...s.toasts.slice(-2), item] }))
    return id
  },
  dismiss: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },
  clear: () => set({ toasts: [] }),
}))

export const showToast = (message: string, options?: ToastOptions) =>
  useToastStore.getState().show(message, options)
