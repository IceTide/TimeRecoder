import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, Download, RotateCcw } from 'lucide-react'
import { exportBackup } from '../db/database'
import { downloadBlob } from '../domain/reportExport'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  message: string
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || '未知渲染错误' }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info)
  }

  private handleBackup = async () => {
    try {
      const data = await exportBackup()
      downloadBlob(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        `timerecoder-emergency-backup-${new Date().toISOString().slice(0, 10)}.json`,
      )
    } catch {
      // ignore
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <div className="error-boundary">
        <div className="error-card">
          <div className="empty-icon" style={{ color: 'var(--red)', background: 'var(--red-soft)' }}>
            <AlertTriangle size={22} />
          </div>
          <h2 style={{ fontSize: 18, color: 'var(--text-strong)' }}>界面遇到意外错误</h2>
          <p style={{ fontSize: 13, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            你的本地数据依然安全。可以尝试重新加载界面，或先导出一份紧急备份。
          </p>
          {this.state.message && (
            <code
              className="mono"
              style={{
                fontSize: 11.5,
                color: 'var(--text-sub)',
                background: 'var(--bg-deep)',
                padding: '6px 10px',
                borderRadius: 6,
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {this.state.message}
            </code>
          )}
          <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
            <button className="btn ghost" onClick={() => void this.handleBackup()}>
              <Download size={15} />导出备份
            </button>
            <button className="btn" onClick={() => window.location.reload()}>
              <RotateCcw size={15} />重新加载
            </button>
          </div>
        </div>
      </div>
    )
  }
}
