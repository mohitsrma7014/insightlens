import { useEffect, useState } from 'react'
import { AGG_LABELS, isAdditiveFormula } from '../lib/format'
import { useApp } from '../lib/context'

export function Field({ label, children, className = '' }) {
  return (
    <div className={`field ${className}`}>
      {label && <label>{label}</label>}
      {children}
    </div>
  )
}

export function Select({ value, onChange, options, placeholder, allowEmpty = false, ...rest }) {
  return (
    <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} {...rest}>
      {(allowEmpty || !value) && <option value="">{placeholder || '— None —'}</option>}
      {options.map((o) => {
        const v = typeof o === 'string' ? o : o.value
        const l = typeof o === 'string' ? o : o.label
        return (
          <option key={v} value={v}>
            {l}
          </option>
        )
      })}
    </select>
  )
}

export function Seg({ value, onChange, options }) {
  return (
    <div className="seg" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)} role="radio" aria-checked={value === o.value}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Choose what to measure: one of your measures, row count, or an aggregate of a numeric column. */
export function MetricPicker({ value, onChange, label = 'Measure', additiveOnly = false }) {
  const { cols, dataset } = useApp()
  const m = value || { agg: 'count' }
  const measures = (dataset.measures || []).filter((x) => x.enabled !== false && (!additiveOnly || isAdditiveFormula(x.formula)))
  const sel = m.measure ? `m:${m.measure}` : m.agg !== 'count' && m.column ? `c:${m.column}` : 'count'
  return (
    <>
      <Field label={label}>
        <select
          className="select"
          value={sel}
          onChange={(e) => {
            const v = e.target.value
            if (v.startsWith('m:')) onChange({ measure: v.slice(2) })
            else if (v.startsWith('c:')) onChange({ column: v.slice(2), agg: m.agg && m.agg !== 'count' && !m.measure ? m.agg : 'sum' })
            else onChange({ agg: 'count' })
          }}
        >
          {measures.length > 0 && (
            <optgroup label="★ Your measures">
              {measures.map((x) => <option key={x.name} value={`m:${x.name}`}>{x.name}</option>)}
            </optgroup>
          )}
          <optgroup label="Basic">
            <option value="count">Row count</option>
            {cols.numeric.map((c) => <option key={c} value={`c:${c}`}>{c}</option>)}
          </optgroup>
        </select>
      </Field>
      {sel.startsWith('c:') && (
        <Field label="Aggregation">
          <select className="select" value={m.agg} onChange={(e) => onChange({ ...m, agg: e.target.value })}>
            {['sum', 'mean', 'median', 'min', 'max', 'nunique'].map((a) => (
              <option key={a} value={a}>
                {AGG_LABELS[a]}
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  )
}

export function FreqPicker({ value, onChange }) {
  return (
    <Field label="Time grain">
      <Seg
        value={value || 'auto'}
        onChange={onChange}
        options={[
          { value: 'auto', label: 'Auto' },
          { value: 'D', label: 'Day' },
          { value: 'W', label: 'Week' },
          { value: 'M', label: 'Month' },
          { value: 'Q', label: 'Qtr' },
          { value: 'Y', label: 'Year' },
        ]}
      />
    </Field>
  )
}

export function Card({ title, sub, actions, children, className = '', bodyStyle }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <div style={{ minWidth: 0 }}>
            {title && <div className="card-title">{title}</div>}
            {sub && <div className="card-sub">{sub}</div>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      <div className="card-body" style={bodyStyle}>
        {children}
      </div>
    </section>
  )
}

export function Loading({ height = 220 }) {
  return <div className="skeleton" style={{ height }} aria-label="Loading" />
}

export function ErrorBox({ error }) {
  return error ? <div className="err">{error}</div> : null
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>
}

export function Modal({ title, onClose, children, footer, width }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={width ? { width } : undefined} role="dialog" aria-modal="true">
        <div className="modal-head">
          {title}
          <span className="spacer" />
          <button className="btn ghost icon" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {children}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

/** Multi-select of columns shown as toggle chips (used for "exclude" lists). */
export function ColumnChips({ options, selected, onChange }) {
  const [open, setOpen] = useState(false)
  const set = new Set(selected)
  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {selected.map((c) => (
          <span className="chip" key={c}>
            <span>{c}</span>
            <button onClick={() => onChange(selected.filter((x) => x !== c))} aria-label={`Remove ${c}`}>
              <Icon name="x" size={12} />
            </button>
          </span>
        ))}
        <button className="btn sm" onClick={() => setOpen(!open)}>
          {open ? 'Done' : selected.length ? 'Edit' : '+ Exclude columns'}
        </button>
      </div>
      {open && (
        <div className="checklist" style={{ marginTop: 8, maxHeight: 180 }}>
          {options.map((c) => (
            <label key={c}>
              <input
                type="checkbox"
                checked={set.has(c)}
                onChange={(e) => onChange(e.target.checked ? [...selected, c] : selected.filter((x) => x !== c))}
              />
              {c}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

const PATHS = {
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4m0 0l-5 5m5-5l5 5M4 20h16',
  trash: 'M4 7h16M9 7V4h6v3m-8 0l1 13h8l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16v4z',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  chart: 'M4 20V10m6 10V4m6 16v-7m4 7H2',
  sun: 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7l1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2l-1.4-1.4M12 8a4 4 0 100 8 4 4 0 000-8z',
  moon: 'M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z',
  download: 'M12 4v12m0 0l-5-5m5 5l5-5M4 20h16',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
}

export function Icon({ name, size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
