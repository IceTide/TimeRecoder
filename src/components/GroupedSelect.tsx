import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { FREE_FOCUS_VALUE, type SelectGroup, type SelectOption, type SelectValue } from '../utils/taskGroups'

/** 受控分组单选组件的公开契约 */
export interface GroupedSelectProps {
  groups: SelectGroup[]
  value: SelectValue | undefined
  onChange: (value: SelectValue | undefined) => void
  disabled?: boolean
  placeholder?: string
  ariaLabel?: string
  className?: string
  formatValue?: (option: SelectOption | undefined, group: SelectGroup | undefined) => ReactNode
  maxPanelHeight?: number
}

/** 扁平化后的选项，用于跨分组键盘导航 */
interface FlatOption {
  option: SelectOption
  group: SelectGroup
}

/** 归一受控值：undefined / '' 均视为自由专注 */
function normalizeValue(value: SelectValue | undefined): SelectValue {
  return value === undefined || value === '' ? FREE_FOCUS_VALUE : value
}

/**
 * 无依赖的受控分组下拉：触发器 + listbox 浮层 + 键盘导航 + 外部点击关闭。
 * 本轮用于专注页关联任务；不读写 store，不改变任何计时与记账语义。
 */
export default function GroupedSelect({
  groups,
  value,
  onChange,
  disabled = false,
  placeholder = '请选择',
  ariaLabel = '选择关联任务',
  className = '',
  formatValue,
  maxPanelHeight = 280,
}: GroupedSelectProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const uid = useId().replace(/:/g, '')
  const listId = `${uid}-gselect-list`
  const optionId = useCallback((index: number) => `${uid}-gselect-opt-${index}`, [uid])

  const currentValue = normalizeValue(value)

  const flatOptions = useMemo<FlatOption[]>(
    () => groups.flatMap((group) => group.options.map((option) => ({ option, group }))),
    [groups],
  )

  // 通过对象引用定位选项在扁平序列中的下标，避免依赖 value 相等（可能重复）
  const flatIndexByOption = useMemo(() => {
    const map = new Map<SelectOption, number>()
    flatOptions.forEach((item, index) => map.set(item.option, index))
    return map
  }, [flatOptions])

  const findIndexByValue = useCallback(
    (target: SelectValue) => flatOptions.findIndex((item) => item.option.value === target),
    [flatOptions],
  )

  const firstEnabledIndex = useCallback(() => {
    const index = flatOptions.findIndex((item) => !item.option.disabled)
    return index >= 0 ? index : 0
  }, [flatOptions])

  const lastEnabledIndex = useCallback(() => {
    for (let i = flatOptions.length - 1; i >= 0; i -= 1) {
      if (!flatOptions[i].option.disabled) return i
    }
    return 0
  }, [flatOptions])

  const selectedIndex = findIndexByValue(currentValue)
  const selected = selectedIndex >= 0 ? flatOptions[selectedIndex] : undefined

  // 受控值变化时同步激活项；已完成的任务不在分组中时保持原来的下标，不重置为 0 造成跳动
  useEffect(() => {
    if (selectedIndex >= 0) setActiveIndex(selectedIndex)
  }, [selectedIndex])

  // 展开后滚动激活项进入视野；关闭时不做任何滚动
  useEffect(() => {
    if (!open) return
    const nodes = panelRef.current?.querySelectorAll<HTMLElement>('.gselect-option')
    nodes?.[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  // 使用 mousedown 判定外部点击，避免与选项 click / 焦点回退产生竞态
  useEffect(() => {
    if (!open || disabled) return
    const onDocumentMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (target && containerRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDocumentMouseDown)
    return () => document.removeEventListener('mousedown', onDocumentMouseDown)
  }, [open, disabled])

  const commit = useCallback(
    (index: number) => {
      const item = flatOptions[index]
      if (!item || item.option.disabled) return
      const nextValue = item.option.value
      onChange(nextValue === FREE_FOCUS_VALUE ? undefined : nextValue)
      setOpen(false)
      triggerRef.current?.focus()
    },
    [flatOptions, onChange],
  )

  const openAtCurrentValue = useCallback(() => {
    const index = findIndexByValue(currentValue)
    setActiveIndex(index >= 0 && !flatOptions[index]?.option.disabled ? index : firstEnabledIndex())
    setOpen(true)
  }, [currentValue, findIndexByValue, flatOptions, firstEnabledIndex])

  const moveActive = useCallback(
    (delta: number) => {
      if (flatOptions.length === 0) return
      if (!open) {
        openAtCurrentValue()
        return
      }
      let next = activeIndex
      for (let step = 0; step < flatOptions.length; step += 1) {
        next = (next + delta + flatOptions.length) % flatOptions.length
        if (!flatOptions[next].option.disabled) {
          setActiveIndex(next)
          return
        }
      }
    },
    [activeIndex, flatOptions, open, openAtCurrentValue],
  )

  const jumpToEdge = useCallback(
    (edge: 'first' | 'last') => {
      const index = edge === 'first' ? firstEnabledIndex() : lastEnabledIndex()
      if (!open) {
        setActiveIndex(index)
        setOpen(true)
        return
      }
      setActiveIndex(index)
    },
    [firstEnabledIndex, lastEnabledIndex, open],
  )

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        moveActive(1)
        break
      case 'ArrowUp':
        event.preventDefault()
        moveActive(-1)
        break
      case 'Home':
        event.preventDefault()
        jumpToEdge('first')
        break
      case 'End':
        event.preventDefault()
        jumpToEdge('last')
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (open) commit(activeIndex)
        else openAtCurrentValue()
        break
      case 'Escape':
        if (open) {
          event.preventDefault()
          setOpen(false)
          triggerRef.current?.focus()
        }
        break
      case 'Tab':
        // 关闭面板但允许焦点自然离开，不拦截 Tab / Shift+Tab
        if (open) setOpen(false)
        break
      default:
        break
    }
  }

  const summary = formatValue
    ? formatValue(selected?.option, selected?.group)
    : (
      <>
        {selected?.group?.color && (
          <span className="gselect-dot" style={{ background: selected.group.color }} aria-hidden="true" />
        )}
        <span className="gselect-option-label">{selected?.option.label ?? placeholder}</span>
      </>
    )

  return (
    <div ref={containerRef} className={`gselect ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        className={`gselect-trigger ${open ? 'open' : ''}`.trim()}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && flatOptions[activeIndex] ? optionId(activeIndex) : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          if (open) setOpen(false)
          else openAtCurrentValue()
        }}
        onKeyDown={onKeyDown}
      >
        <span className="gselect-summary">{summary}</span>
        <ChevronDown size={14} className="gselect-chevron" aria-hidden="true" />
      </button>

      {open && !disabled && (
        <div
          ref={panelRef}
          id={listId}
          className="gselect-panel"
          role="listbox"
          aria-label={ariaLabel}
          style={{ maxHeight: `${maxPanelHeight}px` }}
        >
          {groups.map((group) => (
            <div key={group.key} className="gselect-group" role="group" aria-label={group.label}>
              <div className="gselect-group-title">
                {group.color && (
                  <span className="gselect-dot" style={{ background: group.color }} aria-hidden="true" />
                )}
                <span>{group.label}</span>
              </div>
              {group.options.map((option) => {
                const index = flatIndexByOption.get(option) ?? 0
                const isActive = index === activeIndex
                const isSelected = option.value === currentValue
                return (
                  <div
                    key={`${group.key}:${String(option.value)}`}
                    id={optionId(index)}
                    className={[
                      'gselect-option',
                      isActive ? 'active' : '',
                      isSelected ? 'selected' : '',
                      option.disabled ? 'disabled' : '',
                    ].filter(Boolean).join(' ')}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={option.disabled || undefined}
                    onMouseEnter={() => { if (!option.disabled) setActiveIndex(index) }}
                    onClick={() => { if (!option.disabled) commit(index) }}
                  >
                    <span className="gselect-option-main">
                      {group.color && (
                        <span className="gselect-dot" style={{ background: group.color }} aria-hidden="true" />
                      )}
                      <span className="gselect-option-label">{option.label}</span>
                      {option.tags?.map((tag) => (
                        <span key={tag} className="gselect-chip">{tag}</span>
                      ))}
                    </span>
                    {isSelected && <Check size={13} className="gselect-check" aria-hidden="true" />}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
