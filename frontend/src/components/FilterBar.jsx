import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../lib/context'
import { fmt, fmtDate } from '../lib/format'
import { Field, Icon, Select } from './ui'

export function describeFilter(f) {
  const v = f.value
  switch (f.op) {
    case 'in':
      return v.length <= 2 ? v.join(', ') : `${v.slice(0, 2).join(', ')} +${v.length - 2}`
    case 'not_in':
      return `not ${v.length <= 2 ? v.join(', ') : `${v.length} values`}`
    case 'between':
      return `${v[0] ?? '…'} – ${v[1] ?? '…'}`
    case 'date_between':
      return `${v[0] || '…'} → ${v[1] || '…'}`
    case 'contains':
      return `contains "${v}"`
    default:
      return f.op
  }
}

function addDays(iso, n) {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  d.setDate(d.getDate() + n)
  return d.toISOString().slice(0, 10)
}

function FilterEditor({ column, existing, onApply, onCancel }) {
  const { cols } = useApp()
  const info = cols.info[column]
  const [mode, setMode] = useState(existing?.op === 'not_in' ? 'not_in' : 'in')
  const [picked, setPicked] = useState(new Set(existing?.op === 'in' || existing?.op === 'not_in' ? existing.value : []))
  const [search, setSearch] = useState('')
  const [range, setRange] = useState(existing?.value && !Array.isArray(existing.value) ? ['', ''] : existing?.value || ['', ''])
  const [text, setText] = useState(existing?.op === 'contains' ? existing.value : '')

  if (!info) return null

  if (info.type === 'category') {
    const values = (info.values || []).filter((v) => String(v.value).toLowerCase().includes(search.toLowerCase()))
    return (
      <>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="input" style={{ flex: 1 }} placeholder="Search values…" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
          <select className="select" value={mode} onChange={(e) => setMode(e.target.value)} style={{ width: 96 }}>
            <option value="in">Include</option>
            <option value="not_in">Exclude</option>
          </select>
        </div>
        <div className="checklist">
          {values.map((v) => (
            <label key={v.value}>
              <input
                type="checkbox"
                checked={picked.has(String(v.value))}
                onChange={(e) => {
                  const n = new Set(picked)
                  e.target.checked ? n.add(String(v.value)) : n.delete(String(v.value))
                  setPicked(n)
                }}
              />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.value}</span>
              <span className="cnt">{v.count.toLocaleString()}</span>
            </label>
          ))}
          {!values.length && <div className="muted small" style={{ padding: 8 }}>No matching values</div>}
        </div>
        <Actions disabled={!picked.size} onCancel={onCancel} onApply={() => onApply({ column, op: mode, value: [...picked] })} extra={<button className="btn ghost sm" onClick={() => setPicked(new Set(values.map((v) => String(v.value))))}>Select shown</button>} />
      </>
    )
  }

  if (info.type === 'numeric') {
    return (
      <>
        <div className="muted small">Range in data: {fmt(info.min)} – {fmt(info.max)}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Field label="Min"><input className="input" type="number" value={range[0] ?? ''} onChange={(e) => setRange([e.target.value, range[1]])} placeholder={String(info.min ?? '')} /></Field>
          <Field label="Max"><input className="input" type="number" value={range[1] ?? ''} onChange={(e) => setRange([range[0], e.target.value])} placeholder={String(info.max ?? '')} /></Field>
        </div>
        <Actions disabled={range[0] === '' && range[1] === ''} onCancel={onCancel} onApply={() => onApply({ column, op: 'between', value: [range[0] === '' ? null : Number(range[0]), range[1] === '' ? null : Number(range[1])] })} />
      </>
    )
  }

  if (info.type === 'datetime') {
    const max = fmtDate(info.max)
    const preset = (days) => setRange([addDays(max, -days + 1), max])
    return (
      <>
        <div className="muted small">Data covers {fmtDate(info.min)} → {max}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[['Last 7 days', 7], ['Last 30 days', 30], ['Last 90 days', 90], ['Last 365 days', 365]].map(([l, d]) => (
            <button key={l} className="btn sm" onClick={() => preset(d)}>{l}</button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Field label="From"><input className="input" type="date" value={range[0] || ''} onChange={(e) => setRange([e.target.value, range[1]])} /></Field>
          <Field label="To"><input className="input" type="date" value={range[1] || ''} onChange={(e) => setRange([range[0], e.target.value])} /></Field>
        </div>
        <Actions disabled={!range[0] && !range[1]} onCancel={onCancel} onApply={() => onApply({ column, op: 'date_between', value: [range[0] || null, range[1] || null] })} />
      </>
    )
  }

  return (
    <>
      <Field label="Contains text"><input className="input" value={text} onChange={(e) => setText(e.target.value)} autoFocus /></Field>
      <Actions disabled={!text} onCancel={onCancel} onApply={() => onApply({ column, op: 'contains', value: text })} />
    </>
  )
}

function Actions({ onApply, onCancel, disabled, extra }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      {extra}
      <span className="spacer" />
      <button className="btn" onClick={onCancel}>Cancel</button>
      <button className="btn primary" disabled={disabled} onClick={onApply}>Apply</button>
    </div>
  )
}

export default function FilterBar({ filteredRows }) {
  const { cols, filters, setFilters, dataset, saveViews } = useApp()
  const [open, setOpen] = useState(false)
  const [viewsOpen, setViewsOpen] = useState(false)
  const [viewName, setViewName] = useState('')
  const views = dataset.saved_views || []
  const [column, setColumn] = useState(null)
  const ref = useRef(null)

  useEffect(() => {
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target)) {
        setOpen(false)
        setViewsOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const options = useMemo(
    () => cols.all.map((c) => ({ value: c, label: `${c}  ·  ${cols.info[c].type}` })),
    [cols],
  )
  const existing = filters.find((f) => f.column === column)

  const apply = (f) => {
    setFilters([...filters.filter((x) => x.column !== f.column), f])
    setOpen(false)
    setColumn(null)
  }

  return (
    <div className="filterbar" ref={ref}>
      <Icon name="filter" />
      {filters.map((f) => (
        <span className="chip" key={f.column} title={`${f.column}: ${describeFilter(f)}`}>
          <span onClick={() => { setColumn(f.column); setOpen(true) }} style={{ cursor: 'pointer' }}>
            <b>{f.column}:</b> {describeFilter(f)}
          </span>
          <button onClick={() => setFilters(filters.filter((x) => x !== f))} aria-label={`Remove filter ${f.column}`}>
            <Icon name="x" size={12} />
          </button>
        </span>
      ))}
      <button className="btn sm" onClick={() => { setColumn(null); setOpen(!open) }}>
        <Icon name="plus" size={14} /> Add filter
      </button>
      {filters.length > 0 && (
        <button className="btn ghost sm" onClick={() => setFilters([])}>Clear all</button>
      )}
      <span className="spacer" />
      <div className="menu-wrap">
        <button className="btn sm ghost" onClick={() => { setViewsOpen(!viewsOpen); setOpen(false) }} title="Save and re-use sets of filters">
          ★ Views{views.length ? ` (${views.length})` : ''}
        </button>
        {viewsOpen && (
          <div className="menu right" style={{ width: 300 }}>
            {views.map((v) => (
              <div key={v.id} className="view-item">
                <button onClick={() => { setFilters(v.filters); setViewsOpen(false) }}>
                  <b>{v.name}</b>
                  <span>{v.filters.length ? v.filters.map((f) => `${f.column}: ${describeFilter(f)}`).join(' · ') : 'All data'}</span>
                </button>
                <button className="btn ghost icon" aria-label="Delete view" onClick={() => saveViews(views.filter((x) => x.id !== v.id), 'View deleted')}><Icon name="trash" size={13} /></button>
              </div>
            ))}
            {!views.length && <div className="muted small" style={{ padding: '8px 10px' }}>No saved views yet.</div>}
            <div className="view-save">
              <input className="input" placeholder={filters.length ? 'Name this view, e.g. Shift C – Shaft' : 'Add filters first'} value={viewName} disabled={!filters.length} onChange={(e) => setViewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && viewName.trim() && (saveViews([...views, { id: Math.random().toString(36).slice(2, 9), name: viewName.trim(), filters }], 'View saved'), setViewName(''))} />
              <button className="btn sm primary" disabled={!filters.length || !viewName.trim()} onClick={() => { saveViews([...views, { id: Math.random().toString(36).slice(2, 9), name: viewName.trim(), filters }], 'View saved'); setViewName('') }}>Save</button>
            </div>
          </div>
        )}
      </div>
      <span className="rowcount">
        {filteredRows != null && dataset ? (
          filters.length ? <><b style={{ color: 'var(--ink)' }}>{filteredRows.toLocaleString()}</b> of {dataset.rows.toLocaleString()} rows</> : <>{dataset.rows.toLocaleString()} rows</>
        ) : null}
      </span>
      {open && (
        <div className="popover">
          <Field label="Column">
            <Select value={column} onChange={setColumn} options={options} placeholder="Choose a column…" />
          </Field>
          {column && <FilterEditor key={column} column={column} existing={existing} onApply={apply} onCancel={() => setOpen(false)} />}
        </div>
      )}
    </div>
  )
}
