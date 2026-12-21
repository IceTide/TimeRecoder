import { useEffect, useMemo, useState } from 'react'
import { BookOpen, Eye, EyeOff, FolderOpen, RefreshCw, Save, Tag } from 'lucide-react'
import { DEFAULT_LOG_TEMPLATE, LOG_PLACEHOLDERS, isValidWriteTime, renderDailyLog } from '../domain/obsidianLog'
import { useObsidianLog } from '../hooks/useObsidianLog'
import { useStore } from '../store/useStore'
import { showToast } from '../store/useToastStore'
import type { ObsidianConfig } from '../types'

export default function ObsidianSettings() {
  const obsidianConfig = useStore((s) => s.settings.obsidianConfig)
  const updateSettings = useStore((s) => s.updateSettings)
  const entries = useStore((s) => s.entries)
  const tasks = useStore((s) => s.tasks)
  const sessions = useStore((s) => s.sessions)
  const { writeNow } = useObsidianLog()

  const [draft, setDraft] = useState<ObsidianConfig>(obsidianConfig)
  const [folderOk, setFolderOk] = useState<{ ok: boolean; reason: string } | null>(null)
  const [writing, setWriting] = useState(false)
  const [showPreview, setShowPreview] = useState(false)

  useEffect(() => {
    setDraft(obsidianConfig)
  }, [obsidianConfig])

  useEffect(() => {
    let alive = true
    if (!draft.folder) { setFolderOk(null); return }
    window.electronAPI?.checkFolder?.(draft.folder).then((r) => {
      if (alive) setFolderOk(r)
    })
    return () => { alive = false }
  }, [draft.folder])

  const previewMarkdown = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0)
    const end = new Date(); end.setHours(23, 59, 59, 999)
    const dayEntries = entries.filter((e) => e.startAt >= start.getTime() && e.startAt <= end.getTime())
    const doneSessions = sessions.filter((s) => s.status === 'completed' && s.endAt && s.endAt >= start.getTime() && s.endAt <= end.getTime()).length
    return renderDailyLog({ dayEntries, sessions: doneSessions, tasks, template: draft.template })
  }, [entries, sessions, tasks, draft.template])

  const persist = async (next: ObsidianConfig) => {
    if (!isValidWriteTime(next.writeTime)) {
      showToast('写入时间格式应为 HH:mm（例如 21:00）', { variant: 'warning' })
      return
    }
    await updateSettings({ obsidianConfig: next })
    showToast('Obsidian 日志设置已保存', { variant: 'success' })
  }

  const pickFolder = async () => {
    const folder = await window.electronAPI?.pickFolder?.()
    if (folder) setDraft((prev) => ({ ...prev, folder }))
  }

  const handleWriteNow = async () => {
    if (writing) return
    setWriting(true)
    try {
      const res = await writeNow(draft)
      showToast(res.message, { variant: res.ok ? 'success' : 'warning' })
    } finally {
      setWriting(false)
    }
  }

  return (
    <div className="card card-pad">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div className="card-title">
            <BookOpen size={16} style={{ color: 'var(--accent)' }} />
            Obsidian 每日日志
          </div>
          <div className="card-sub">每天自动将当天时间投入写入指定 Vault 文件夹的 YYYY-MM-DD.md</div>
        </div>
        <button
          className={`switch ${draft.enabled ? 'on' : ''}`}
          aria-label="Obsidian 每日日志开关"
          onClick={() => {
            const next = { ...draft, enabled: !draft.enabled }
            setDraft(next)
            void persist(next)
          }}
        >
          <span className="switch-knob" />
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 18 }}>
        <div className="field">
          <label>日志文件夹</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input className="input" value={draft.folder} readOnly placeholder="点击右侧按钮选择 Obsidian Vault 中的目录" />
            <button className="btn ghost" onClick={() => void pickFolder()} title="选择文件夹">
              <FolderOpen size={15} />选择
            </button>
          </div>
          {folderOk && (
            <span className="field-hint" style={{ color: folderOk.ok ? 'var(--green)' : 'var(--red)' }}>
              {folderOk.ok ? '✓ 文件夹可写' : `✗ ${folderOk.reason}`}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="obsidian-write-time">每日写入时间</label>
          <div className="inline-control-row">
            <input
              id="obsidian-write-time"
              className="input tabular"
              type="time"
              style={{ width: 152 }}
              value={draft.writeTime}
              onChange={(e) => setDraft((prev) => ({ ...prev, writeTime: e.target.value }))}
            />
            <button className="btn ghost" disabled={writing} onClick={() => void handleWriteNow()}>
              <RefreshCw size={14} className={writing ? 'spin' : ''} />
              {writing ? '写入中…' : '立即生成今日日志'}
            </button>
          </div>
          <span className="field-hint">到点后当天首次运行自动写入一次，不会重复覆盖</span>
        </div>

        <div className="field">
          <label>
            <span>日志模板（Markdown）</span>
            <button className="chip" onClick={() => setShowPreview((v) => !v)}>
              {showPreview ? <EyeOff size={12} /> : <Eye size={12} />}
              {showPreview ? '隐藏预览' : '预览效果'}
            </button>
          </label>
          <textarea
            className="textarea mono"
            style={{ minHeight: 140, fontSize: 12.5 }}
            value={draft.template || DEFAULT_LOG_TEMPLATE}
            onChange={(e) => setDraft((prev) => ({ ...prev, template: e.target.value }))}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-faint)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Tag size={12} /> 占位符：
            </span>
            {LOG_PLACEHOLDERS.map((p) => (
              <button
                key={p.key}
                className="badge mono"
                title={`点击插入：${p.desc}`}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    template: `${prev.template || DEFAULT_LOG_TEMPLATE}${p.key}`,
                  }))
                }
              >
                {p.key}
              </button>
            ))}
          </div>
        </div>

        {showPreview && (
          <div
            className="mono"
            style={{
              background: 'var(--bg-deep)',
              border: '1px solid var(--border-soft)',
              borderRadius: 10,
              padding: 14,
              fontSize: 12,
              lineHeight: 1.6,
              whiteSpace: 'pre-wrap',
              color: 'var(--text-sub)',
              maxHeight: 260,
              overflowY: 'auto',
            }}
          >
            {previewMarkdown}
          </div>
        )}

        <div>
          <button className="btn" onClick={() => void persist(draft)}>
            <Save size={14} />保存 Obsidian 设置
          </button>
        </div>
      </div>
    </div>
  )
}
