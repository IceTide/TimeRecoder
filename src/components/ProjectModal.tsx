import { useEffect, useState } from 'react'
import Modal from './Modal'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'

const PALETTE = [
  '#3F6FA2',
  '#4A8796',
  '#3A7D54',
  '#A67534',
  '#BA4A42',
  '#7C7C82',
  '#6B74A6',
  '#9A6852',
]

export default function ProjectModal() {
  const editingId = useUIStore((s) => s.editingProjectId)
  const close = useUIStore((s) => s.closeProjectModal)
  const projects = useStore((s) => s.projects)
  const currencySymbol = useStore((s) => s.settings.currencySymbol)
  const addProject = useStore((s) => s.addProject)
  const updateProject = useStore((s) => s.updateProject)

  const [name, setName] = useState('')
  const [color, setColor] = useState(PALETTE[0])
  const [description, setDescription] = useState('')
  const [hourlyRate, setHourlyRate] = useState('')

  useEffect(() => {
    if (editingId === null) return
    if (editingId === 'new') {
      setName('')
      setColor(PALETTE[projects.length % PALETTE.length])
      setDescription('')
      setHourlyRate('')
    } else {
      const target = projects.find((p) => p.id === editingId)
      if (!target) { close(); return }
      setName(target.name)
      setColor(target.color)
      setDescription(target.description ?? '')
      setHourlyRate(target.hourlyRate ? String(target.hourlyRate) : '')
    }
  }, [editingId, projects, close])

  if (editingId === null) return null

  const save = async () => {
    const cleanName = name.trim()
    if (!cleanName) {
      showToast('请输入项目名称', { variant: 'warning' })
      return
    }
    const rateNum = Number(hourlyRate)
    const rate = hourlyRate.trim() && Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : undefined

    if (editingId === 'new') {
      await addProject({
        name: cleanName,
        color,
        description: description.trim() || undefined,
        hourlyRate: rate,
        createdAt: Date.now(),
      })
      showToast(`已创建项目「${cleanName}」`, { variant: 'success' })
    } else {
      await updateProject(editingId, {
        name: cleanName,
        color,
        description: description.trim() || undefined,
        hourlyRate: rate,
      })
      showToast('项目已更新', { variant: 'success' })
    }
    close()
  }

  return (
    <Modal
      title={editingId === 'new' ? '新建项目' : '编辑项目'}
      onClose={close}
      footer={
        <>
          <button className="btn ghost" onClick={close}>取消</button>
          <button className="btn" onClick={() => void save()}>
            {editingId === 'new' ? '创建' : '保存'}
          </button>
        </>
      }
    >
      <div className="field">
        <label>项目名称 *</label>
        <input
          className="input"
          autoFocus
          value={name}
          placeholder="例如：产品研发、客户 A 咨询"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
        />
      </div>

      <div className="field">
        <label>识别色</label>
        <div className="color-palette">
          {PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              className={`color-dot-btn ${color === c ? 'active' : ''}`}
              style={{ background: c }}
              aria-label={`选择颜色 ${c}`}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
      </div>

      <div className="field">
        <label>项目简介（可选）</label>
        <input
          className="input"
          value={description}
          placeholder="一句话描述项目目标"
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="field">
        <label>默认小时费率（可选，{currencySymbol}/小时）</label>
        <input
          className="input"
          type="number"
          min="0"
          step="10"
          value={hourlyRate}
          placeholder="用于客户工时报告自动估算费用"
          onChange={(e) => setHourlyRate(e.target.value)}
        />
      </div>
    </Modal>
  )
}
