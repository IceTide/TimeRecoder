import {
  useCallback, useEffect, useId, useMemo, useRef, useState,
  type KeyboardEvent, type ReactNode,
} from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { FREE_FOCUS_VALUE, type SelectGroup, type SelectOption, type SelectValue } from '../domain/taskGroups'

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

interface FlatOption {
  option: SelectOption
  group: SelectGroup
}

function normalizeValue(value: SelectValue | undefined): SelectValue {
  return value === undefined || value === '' ? FREE_FOCUS_VALUE : value
}

export default function GroupedSelect({
  groups,
  value,
  onChange,
  disabled = false,
  placeholder = '请选择',
  ariaLabel = '选择关联任务',
  className = '',
  formatValue,
  maxPanelHeight = 300,
}: GroupedSelectProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const uid = useId().replace(/:/g, '')
  const listId = `${uid}-gselect-list`
  const optionId = useCallback((index: number) => `${uid}-gselect-opt-${index}`, [uid])

  const currentValue = normalizeValue(value)

  const totalOptionCount = useMemo(
    () => groups.reduce((acc, g) => acc + g.options.length, 0),
    [groups],
  )
  const showSearch = totalOptionCount > 6

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return groups
    return groups
      .map((g) => ({
        ...g,
        options: g.options.filter(
          (o) =>
            o.label.toLowerCase().includes(q) ||
            g.label.toLowerCase().includes(q) ||
            (o.tags ?? []).some((t) => t.toLowerCase().includes(q)),
        ),
      }))
      .filter((g) => g.options.length > 0)
  }, [groups, search])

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

  useEffect(() => {
    if (!open) {
      setSearch('')
      return
    }
    if (showSearch) {
      window.setTimeout(() => searchRef.current?.focus(), 0)
    }
  }, [open, showSearch])

  useEffect(() => {
    if (!open || disabled) return
    const onDown = (event: MouseEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, disabled])

  useEffect(() => {
    if (!open) return
    const nodes = panelRef.current?.querySelectorAll<HTMLElement>('.gselect-option')
    nodes?.[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const commit = useCallback(
    (index: number) => {
      const item = flatVisible[index]
      if (!item || item.option.disabled) return
      onChange(item.option.value === FREE_FOCUS_VALUE ? undefined : item.option.value)
      setOpen(false)
      triggerRef.current?.focus()
    },
    [flatVisible, onChange],
  )

  const openPanel = () => {
    const idx = flatAll.findIndex((i) => i.option.value === currentValue)
    setActiveIndex(idx >= 0 ? idx : 0)
    setOpen(true)
  }

  const moveActive = (delta: number) => {
    if (!flatVisible.length) return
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

  return (
    <div ref={containerRef} className={`gselect ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        className={`gselect-trigger ${open ? 'open' : ''}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={onKeyDown}
      >
        <span className="gselect-summary">{summary}</span>
        <ChevronDown size={14} style={{ flexShrink: 0, color: 'var(--text-faint)' }} />
      </button>

      {open && !disabled && (
        <div
          id={listId}
          className="gselect-panel"
          role="listbox"
          aria-label={ariaLabel}
        >
          {showSearch && (
            <div className="gselect-search-wrap">
              <Search size={13} />
              <input
                ref={searchRef}
                className="gselect-search"
                placeholder="筛选任务或项目…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setActiveIndex(0)
                }}
                onKeyDown={onKeyDown}
              />
            </div>
          )}
          <div ref={panelRef} className="gselect-scroll" style={{ maxHeight: maxPanelHeight }}>
            {filteredGroups.length === 0 ? (
              <div style={{ padding: 14, fontSize: 12.5, color: 'var(--text-faint)', textAlign: 'center' }}>
                无匹配任务
              </div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.key} role="group" aria-label={group.label}>
                  <div className="gselect-group-title">
                    {group.color && <span className="gselect-dot" style={{ background: group.color }} />}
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
                        className={`gselect-option ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}`}
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => commit(index)}
                      >
                        <span className="gselect-option-main">
                          {group.color && <span className="gselect-dot" style={{ background: group.color }} />}
                          <span className="gselect-option-label">{option.label}</span>
                        </span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {option.estimatedMin && (
                            <span className="gselect-est">{option.estimatedMin}m</span>
                          )}
                          {isSelected && <Check size={13} />}
                        </span>
                      </div>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
