import Modal from './Modal'
import { useUIStore } from '../store/useUIStore'

const IN_APP = [
  { label: '打开命令面板 / 快速搜索', keys: ['Ctrl', 'K'] },
  { label: '切换到专注工作台', keys: ['Ctrl', '1'] },
  { label: '切换到日程安排', keys: ['Ctrl', '2'] },
  { label: '切换到待办任务', keys: ['Ctrl', '3'] },
  { label: '切换到分析与报告', keys: ['Ctrl', '4'] },
  { label: '打开设置', keys: ['Ctrl', ','] },
  { label: '开始 / 暂停 / 继续专注（专注页）', keys: ['Space'] },
  { label: '打开 / 关闭独立玻璃悬浮窗', keys: ['Ctrl', 'Shift', 'M'] },
  { label: '显示快捷键速查', keys: ['?'] },
]

const GLOBAL = [
  { label: '开始 / 结束专注（系统全局）', keys: ['Ctrl', 'Shift', 'F'] },
  { label: '显示 / 隐藏主窗口（系统全局）', keys: ['Ctrl', 'Shift', 'D'] },
  { label: '锁定 / 解锁悬浮窗（鼠标穿透，系统全局）', keys: ['Ctrl', 'Shift', 'L'] },
]

export default function ShortcutsModal() {
  const open = useUIStore((s) => s.shortcutsOpen)
  const setOpen = useUIStore((s) => s.setShortcutsOpen)
  if (!open) return null

  return (
    <Modal title="快捷键速查" onClose={() => setOpen(false)} wide>
      <div>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-faint)', marginBottom: 6 }}>应用内快捷键</div>
        {IN_APP.map((s) => (
          <div className="shortcut-row" key={s.label}>
            <span>{s.label}</span>
            <span style={{ display: 'flex', gap: 4 }}>
              {s.keys.map((k) => <kbd className="kbd" key={k}>{k}</kbd>)}
            </span>
          </div>
        ))}
      </div>
      <div>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-faint)', marginBottom: 6 }}>桌面全局快捷键（失焦可用）</div>
        {GLOBAL.map((s) => (
          <div className="shortcut-row" key={s.label}>
            <span>{s.label}</span>
            <span style={{ display: 'flex', gap: 4 }}>
              {s.keys.map((k) => <kbd className="kbd" key={k}>{k}</kbd>)}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  )
}
