import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import { FREE_FOCUS_VALUE, type SelectGroup, type SelectOption, type SelectValue } from '../domain/taskGroups'

export interface GroupedSelectProps {
  groups: SelectGroup[]
  value?: SelectValue | undefined
  onChange?: (value: SelectValue | undefined) => void
  multiple?: boolean
  values?: SelectValue[]
  onChangeMultiple?: (values: SelectValue[]) => void
  compactTrigger?: ReactNode
  disabled?: boolean
  placeholder?: string
  ariaLabel?: string
  className?: string
  formatValue?: (option: SelectOption | undefined, group: SelectGroup | undefined) => ReactNode
  maxPanelHeight?: number
}

interface FlatOption {
  option: SelectOption
  group: SelectGroup
}

interface PanelPos {
  left: number
  width: number
  top?: number
  bottom?: number
  maxListHeight: number
}

function normalizeValue(value: SelectValue | undefined): SelectValue {
  return value === undefined || value === '' ? FREE_FOCUS_VALUE : value
}

export default function GroupedSelect({
  groups,
  value,
  onChange,
  multiple = false,
  values,
  onChangeMultiple,
  compactTrigger,
  disabled = false,
  placeholder = '请选择',
  ariaLabel = '选择关联任务',
  className = '',
  formatValue,
  maxPanelHeight = 360,
}: GroupedSelectProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeGroupKey, setActiveGroupKey] = useState<string>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const [panelPos, setPanelPos] = useState<PanelPos | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const portalRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const scrollToActiveRef = useRef(false)
  const uid = useId().replace(/:/g, '')
  const listId = `${uid}-gselect-list`
  const optionId = useCallback((index: number) => `${uid}-gselect-opt-${index}`, [uid])

  const selectedValues = useMemo<SelectValue[]>(() => {
    if (multiple) {
      return (values ?? []).filter((v) => v !== FREE_FOCUS_VALUE)
    }
    const norm = normalizeValue(value)
    return norm === FREE_FOCUS_VALUE ? [] : [norm]
  }, [multiple, values, value])

  const selectedSet = useMemo(() => new Set<SelectValue>(selectedValues), [selectedValues])
  const currentValue = selectedValues[0] ?? FREE_FOCUS_VALUE

  const totalOptionCount = useMemo(
    () => groups.reduce((acc, g) => acc + g.options.length, 0),
    [groups],
  )
  const taskGroups = useMemo(
    () => groups.filter((g) => g.key !== 'free'),
    [groups],
  )
  const taskOptionCount = useMemo(
    () => taskGroups.reduce((acc, g) => acc + g.options.length, 0),
    [taskGroups],
  )
  const showSearch = taskOptionCount > 3 || totalOptionCount > 4
  const showGroupFilters = taskGroups.length >= 2 && taskOptionCount > 4

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const base = activeGroupKey === 'all'
      ? groups
      : groups.filter((g) => g.key === activeGroupKey)
    if (!q) return base
    return base
      .map((g) => {
        const groupMatches = g.label.toLowerCase().includes(q)
        return {
          ...g,
          options: g.options.filter(
            (o) =>
              groupMatches ||
              o.label.toLowerCase().includes(q) ||
              (o.tags ?? []).some((t) => t.toLowerCase().includes(q)),
          ),
        }
      })
      .filter((g) => g.options.length > 0)
  }, [groups, search, activeGroupKey])

  const flatAll = useMemo<FlatOption[]>(
    () => groups.flatMap((group) => group.options.map((option) => ({ option, group }))),
    [groups],
  )

  const flatVisible = useMemo<FlatOption[]>(
    () => filteredGroups.flatMap((group) => group.options.map((option) => ({ option, group }))),
    [filteredGroups],
  )

  const flatIndexByOption = useMemo(() => {
    const map = new Map<SelectOption, number>()
    flatVisible.forEach((item, index) => map.set(item.option, index))
    return map
  }, [flatVisible])

  const selected = useMemo(
    () => flatAll.find((item) => item.option.value === currentValue),
    [flatAll, currentValue],
  )

  const updatePanelPos = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewportW = window.innerWidth
    const viewportH = window.innerHeight
    const pad = 12
    const gap = 6
    const width = Math.min(Math.max(rect.width, 300), viewportW - pad * 2)
    const left = Math.max(pad, Math.min(rect.left, viewportW - width - pad))

    const spaceBelow = viewportH - rect.bottom - gap - pad
    const spaceAbove = rect.top - gap - pad
    const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow
    const availSpace = openAbove ? spaceAbove : spaceBelow
    const chromeHeight = (showSearch ? 42 : 0) + (showGroupFilters ? 38 : 0) + (multiple ? 40 : 0) + 12
    const maxListHeight = Math.max(120, Math.min(maxPanelHeight, Math.floor(availSpace - chromeHeight)))

    setPanelPos(
      openAbove
        ? { left, width, bottom: viewportH - rect.top + gap, maxListHeight }
        : { left, width, top: rect.bottom + gap, maxListHeight },
    )
  }, [maxPanelHeight, showSearch, showGroupFilters, multiple])

  useLayoutEffect(() => {
    if (!open || disabled) return
    updatePanelPos()
  }, [open, disabled, updatePanelPos])

  useEffect(() => {
    if (!open || disabled) return
    const onResize = () => updatePanelPos()
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && portalRef.current?.contains(target)) return
      updatePanelPos()
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, disabled, updatePanelPos])

  useEffect(() => {
    if (!open) {
      setSearch('')
      setActiveGroupKey('all')
      return
    }
    if (showSearch) {
      window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 0)
    }
  }, [open, showSearch])

  useEffect(() => {
    if (!open || disabled) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (containerRef.current?.contains(target)) return
      if (portalRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, disabled])

  useEffect(() => {
    if (!open || !scrollToActiveRef.current) return
    scrollToActiveRef.current = false
    const nodes = listRef.current?.querySelectorAll<HTMLElement>('.gselect-option')
    nodes?.[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex, panelPos])

  const commit = useCallback(
    (index: number) => {
      const item = flatVisible[index]
      if (!item || item.option.disabled) return
      if (multiple && onChangeMultiple) {
        if (item.option.value === FREE_FOCUS_VALUE) {
          onChangeMultiple([])
          setOpen(false)
          triggerRef.current?.focus()
          return
        }
        const exists = selectedValues.includes(item.option.value)
        const next = exists
          ? selectedValues.filter((v) => v !== item.option.value)
          : [...selectedValues, item.option.value]
        onChangeMultiple(next)
        return
      }
      onChange?.(item.option.value === FREE_FOCUS_VALUE ? undefined : item.option.value)
      setOpen(false)
      triggerRef.current?.focus()
    },
    [flatVisible, multiple, onChangeMultiple, selectedValues, onChange],
  )

  const openPanel = () => {
    const idx = flatAll.findIndex((i) => i.option.value === currentValue)
    scrollToActiveRef.current = true
    setActiveIndex(idx >= 0 ? idx : 0)
    setOpen(true)
  }

  const moveActive = (delta: number) => {
    if (!flatVisible.length) return
    scrollToActiveRef.current = true
    setActiveIndex((prev) => (prev + delta + flatVisible.length) % flatVisible.length)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (disabled) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) openPanel()
      else moveActive(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) openPanel()
      else moveActive(-1)
    } else if (event.key === 'Enter' || (event.key === ' ' && event.currentTarget === triggerRef.current)) {
      event.preventDefault()
      if (open) commit(activeIndex)
      else openPanel()
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    } else if (event.key === 'Tab' && open) {
      setOpen(false)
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

  const visibleTaskCount = useMemo(
    () => filteredGroups.reduce((acc, g) => acc + (g.key === 'free' ? 0 : g.options.length), 0),
    [filteredGroups],
  )

  const panelInlineStyle: CSSProperties | undefined = panelPos
    ? {
        left: panelPos.left,
        width: panelPos.width,
        ...(panelPos.top !== undefined ? { top: panelPos.top } : {}),
        ...(panelPos.bottom !== undefined ? { bottom: panelPos.bottom } : {}),
      }
    : undefined

  return (
    <div ref={containerRef} className={`gselect ${compactTrigger ? 'compact' : ''} ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        className={compactTrigger ? `gselect-compact-trigger ${open ? 'open' : ''}` : `gselect-trigger ${open ? 'open' : ''}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={onKeyDown}
      >
        {compactTrigger ?? (
          <>
            <span className="gselect-summary">{summary}</span>
            <ChevronDown
              size={14}
              style={{
                flexShrink: 0,
                color: 'var(--text-faint)',
                transform: open ? 'rotate(180deg)' : undefined,
                transition: 'transform 0.16s var(--ease)',
              }}
            />
          </>
        )}
      </button>

      {open && !disabled && panelPos && createPortal(
        <div
          ref={portalRef}
          id={listId}
          className="gselect-panel"
          style={panelInlineStyle}
          role="listbox"
          aria-multiselectable={multiple || undefined}
          aria-label={ariaLabel}
        >
          {showSearch && (
            <div className="gselect-search-wrap">
              <Search size={13} style={{ flexShrink: 0 }} />
              <input
                ref={searchRef}
                className="gselect-search"
                placeholder="搜索任务、项目或标签…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setActiveIndex(0)
                }}
                onKeyDown={onKeyDown}
              />
              {search ? (
                <button
                  type="button"
                  className="gselect-search-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setSearch('')
                    setActiveIndex(0)
                    searchRef.current?.focus()
                  }}
                >
                  <X size={12} />
                </button>
              ) : (
                <span className="gselect-count">{visibleTaskCount} 项</span>
              )}
            </div>
          )}

          {showGroupFilters && (
            <div
              className="gselect-filter-bar"
              role="tablist"
              aria-label="按项目筛选"
              onWheel={(e) => {
                if (e.currentTarget.scrollWidth <= e.currentTarget.clientWidth) return
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  e.preventDefault()
                  e.currentTarget.scrollLeft += e.deltaY
                }
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeGroupKey === 'all'}
                className={`gselect-filter-chip ${activeGroupKey === 'all' ? 'active' : ''}`}
                onClick={() => {
                  setActiveGroupKey('all')
                  setActiveIndex(0)
                  if (listRef.current) listRef.current.scrollTop = 0
                }}
              >
                全部
              </button>
              {taskGroups.map((g) => (
                <button
                  key={g.key}
                  type="button"
                  role="tab"
                  aria-selected={activeGroupKey === g.key}
                  className={`gselect-filter-chip ${activeGroupKey === g.key ? 'active' : ''}`}
                  onClick={() => {
                    setActiveGroupKey(g.key)
                    setActiveIndex(0)
                    if (listRef.current) listRef.current.scrollTop = 0
                  }}
                >
                  {g.color && <span className="gselect-dot" style={{ background: g.color }} />}
                  <span>{g.label}</span>
                  <span className="gselect-filter-count">{g.options.length}</span>
                </button>
              ))}
            </div>
          )}

          <div
            ref={listRef}
            className="gselect-scroll"
            style={{ maxHeight: panelPos.maxListHeight }}
          >
            {filteredGroups.length === 0 ? (
              <div style={{ padding: '18px 14px', fontSize: 12.5, color: 'var(--text-faint)', textAlign: 'center' }}>
                没有找到匹配的待办任务
              </div>
            ) : (
              filteredGroups.map((group, groupIdx) => (
                <div
                  key={group.key}
                  className={group.key === 'free' && groupIdx < filteredGroups.length - 1 ? 'gselect-free-group' : undefined}
                  role="group"
                  aria-label={group.label}
                >
                  {!group.hideLabel && (
                    <div className="gselect-group-title">
                      <span className="gselect-group-label">
                        {group.color && <span className="gselect-dot" style={{ background: group.color }} />}
                        <span>{group.label}</span>
                      </span>
                      <span className="gselect-group-count">{group.options.length}</span>
                    </div>
                  )}
                  {group.options.map((option) => {
                    const index = flatIndexByOption.get(option) ?? 0
                    const isActive = index === activeIndex
                    const isFreeOpt = option.value === FREE_FOCUS_VALUE
                    const isSelected = multiple
                      ? (isFreeOpt ? selectedValues.length === 0 : selectedSet.has(option.value))
                      : option.value === currentValue
                    return (
                      <div
                        key={`${group.key}:${String(option.value)}`}
                        id={optionId(index)}
                        className={`gselect-option ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}`}
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => commit(index)}
                      >
                        <span className="gselect-option-main">
                          {multiple && !isFreeOpt && (
                            <span className={`gselect-checkbox ${isSelected ? 'checked' : ''}`} aria-hidden="true">
                              {isSelected && <Check size={10} strokeWidth={2.8} />}
                            </span>
                          )}
                          {group.color && <span className="gselect-dot" style={{ background: group.color }} />}
                          <span className="gselect-option-label">{option.label}</span>
                        </span>
                        <span className="gselect-option-meta">
                          {option.status === 'doing' && (
                            <span className="gselect-meta-pill doing">进行中</span>
                          )}
                          {option.priority === 'high' && (
                            <span className="gselect-meta-pill high">高优</span>
                          )}
                          {option.estimatedMin && (
                            <span className="gselect-est">{option.estimatedMin}m</span>
                          )}
                          {(!multiple || isFreeOpt) && isSelected && <Check size={13} style={{ flexShrink: 0 }} />}
                        </span>
                      </div>
                    )
                  })}
                </div>
              ))
            )}
          </div>
          {multiple && (
            <div className="gselect-multi-foot">
              <span className="gselect-multi-hint">
                {selectedValues.length === 0
                  ? '支持多选并行待办'
                  : `已选 ${selectedValues.length} 项并行待办`}
              </span>
              <div className="gselect-multi-actions">
                {selectedValues.length > 0 && (
                  <button
                    type="button"
                    className="gselect-foot-btn"
                    onClick={() => onChangeMultiple?.([])}
                  >
                    清空
                  </button>
                )}
                <button
                  type="button"
                  className="gselect-foot-btn primary"
                  onClick={() => {
                    setOpen(false)
                    triggerRef.current?.focus()
                  }}
                >
                  完成
                </button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
