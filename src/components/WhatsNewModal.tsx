import { useCallback, useEffect } from 'react'
import { AlertTriangle, CheckCircle2, Clock, Cpu, FolderSync, Music, X } from 'lucide-react'
import appIcon from '../assets/app-icon.png'
import * as repo from '../db/database'
import { getReleaseNoteForVersion, normalizeVersion, type ReleaseHighlight } from '../domain/changelog'
import { LAST_SEEN_VERSION_KEY } from '../domain/storageKeys'
import { useUIStore } from '../store/useUIStore'

const HIGHLIGHT_ICON: Record<ReleaseHighlight['icon'], typeof Cpu> = {
  cpu: Cpu,
  music: Music,
  storage: FolderSync,
  clock: Clock,
}

function formatMigrationCounts(
  projects: number,
  tasks: number,
  entries: number,
  sessions: number,
  events: number,
): string {
  const parts: string[] = []
  if (projects > 0) parts.push(`${projects} 个项目`)
  if (tasks > 0) parts.push(`${tasks} 条任务`)
  if (entries > 0) parts.push(`${entries} 条记录`)
  if (sessions > 0) parts.push(`${sessions} 次专注`)
  if (events > 0) parts.push(`${events} 个日程`)
  return parts.join('、')
}

export default function WhatsNewModal() {
  const open = useUIStore((s) => s.whatsNewOpen)
  const version = useUIStore((s) => s.whatsNewVersion)
  const migration = useUIStore((s) => s.whatsNewMigration)
  const closeWhatsNew = useUIStore((s) => s.closeWhatsNew)

  const note = getReleaseNoteForVersion(version)
  const ackVersion = normalizeVersion(version) || note.version

  const handleClose = useCallback(() => {
    closeWhatsNew()
    try {
      localStorage.setItem(LAST_SEEN_VERSION_KEY, ackVersion)
    } catch {
      // ignore storage restrictions
    }
    void repo
      .setSetting('lastSeenVersion', ackVersion)
      .then(() => repo.flushDiskDbSync())
      .catch(() => {
        // ignore transient persistence failure
      })
  }, [ackVersion, closeWhatsNew])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, handleClose])

  if (!open) return null

  const migrationSummary = migration?.migrated
    ? formatMigrationCounts(
        migration.projectsCount,
        migration.tasksCount,
        migration.entriesCount,
        migration.sessionsCount,
        migration.eventsCount,
      )
    : ''

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        className="whats-new-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="TimeRecoder 更新内容"
      >
        <button
          type="button"
          className="icon-btn whats-new-close"
          aria-label="关闭"
          onClick={handleClose}
        >
          <X size={16} />
        </button>

        <div className="whats-new-body">
          <div className="whats-new-hero">
            <img src={appIcon} alt="TimeRecoder" className="whats-new-icon" />
            <div className="whats-new-hero-copy">
              <div className="whats-new-meta">
                <span className="whats-new-ver">v{note.version}</span>
                <span className="whats-new-date">{note.date}</span>
              </div>
              <h2 className="whats-new-headline">{note.headline}</h2>
              <p className="whats-new-summary">{note.summary}</p>
            </div>
          </div>

          {migration?.migrated && (
            <div className="whats-new-notice success">
              <CheckCircle2 size={16} />
              <div>
                <div className="whats-new-notice-title">
                  已自动从 v1.0.3 备份并迁移本地数据，旧版冗余缓存已清理
                </div>
                {migrationSummary && (
                  <div className="whats-new-notice-sub">已校验迁移：{migrationSummary}</div>
                )}
              </div>
            </div>
          )}

          {migration?.status === 'kept_backup' && (
            <div className="whats-new-notice warning">
              <AlertTriangle size={16} />
              <div>
                <div className="whats-new-notice-title">
                  旧版数据迁移未自动清理，已完整保留备份以保障数据安全
                </div>
                {migration.backupPath && (
                  <div className="whats-new-notice-sub">备份路径：{migration.backupPath}</div>
                )}
              </div>
            </div>
          )}

          <div className="whats-new-list">
            {note.highlights.map((item) => {
              const Icon = HIGHLIGHT_ICON[item.icon]
              return (
                <div className="whats-new-item" key={item.title}>
                  <span className="whats-new-item-icon">
                    <Icon size={17} strokeWidth={1.75} />
                  </span>
                  <div className="whats-new-item-copy">
                    <div className="whats-new-item-title">{item.title}</div>
                    <div className="whats-new-item-desc">{item.description}</div>
                  </div>
                </div>
              )
            })}
          </div>

          {note.improvements.length > 0 && (
            <div className="whats-new-more">
              <div className="whats-new-more-label">更多细节优化</div>
              <ul className="whats-new-more-list">
                {note.improvements.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="whats-new-foot">
          <span className="whats-new-foot-hint">随时可在「设置 → 关于」再次查看</span>
          <button type="button" className="btn primary whats-new-cta" onClick={handleClose}>
            开始使用
          </button>
        </div>
      </div>
    </div>
  )
}
