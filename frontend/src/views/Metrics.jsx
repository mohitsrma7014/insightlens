import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { api, errMsg } from '../lib/api'
import { fmt, fmtM, isAdditiveFormula } from '../lib/format'
import { Card, Empty, Field, Icon, Loading, Modal, Seg } from '../components/ui'

const KIND = {
  column: { field: 'calc_columns', label: 'Calculated column', plural: 'Calculated columns', badge: 'neutral', icon: '▦' },
  measure: { field: 'measures', label: 'Measure', plural: 'Measures', badge: 'good', icon: 'Σ' },
  rule: { field: 'rules', label: 'Rule', plural: 'Rules (exclude rows)', badge: 'warn', icon: '⊘' },
}

const HELP = {
  column: {
    what: 'A new column calculated for every row. Use it to combine columns or add conditions. It then works like any other column (filters, charts, measures).',
    funcs: ['IF(', 'COALESCE(', 'ROUND(', 'ABS(', 'MIN(', 'MAX(', 'CONTAINS(', 'IN(', 'YEAR(', 'MONTH(', 'AND', 'OR'],
    examples: [
      ['Total rejection from several columns', '[Casting Rej] + [Machining Rej] + [Visual Rej]'],
      ['Empty cells count as 0', 'COALESCE([Rej A], 0) + COALESCE([Rej B], 0)'],
      ['Condition', 'IF([Setup] = "Yes", 0, [Rejection Qty])'],
      ['Label rows', 'IF([Rejection %] > 5, "High", "Normal")'],
    ],
  },
  measure: {
    what: 'A number calculated for any group — overall, per machine, per month… Ratios are calculated correctly per group (total rejections ÷ total production), not as an average of row percentages.',
    funcs: ['SUM(', 'AVG(', 'COUNT()', 'COUNTIF(', 'DISTINCT(', 'MIN(', 'MAX(', 'MEDIAN(', 'IF(', 'ROUND('],
    examples: [
      ['Rejection %', 'SUM([Total Rejection]) / SUM([Production Qty]) * 100'],
      ["Don't count setup rows", 'SUM(IF([Setup] = "Yes", 0, [Rejection])) / SUM(IF([Setup] = "Yes", 0, [Production])) * 100'],
      ['Share of rows with a status', 'COUNTIF([Status] = "Rejected") / COUNT() * 100'],
      ['Average order value', 'SUM([Sales]) / DISTINCT([Order No])'],
    ],
  },
  rule: {
    what: 'Rows matching the condition are removed from every analysis (the file itself is not changed). Turn a rule off anytime.',
    funcs: ['AND', 'OR', 'NOT', 'IN(', 'CONTAINS(', 'ISNULL(', '<>', '>=', '<='],
    examples: [
      ['Remove setup / trial rows', '[Setup] = "Yes"'],
      ['Several values', 'IN([Shift], "Trial", "Test")'],
      ['Remove rows with no production', '[Production Qty] <= 0 OR ISNULL([Production Qty])'],
      ['Before a date', '[Date] < "2026-04-01"'],
    ],
  },
}

const uid = () => Math.random().toString(36).slice(2, 9)

function Editor({ kind, initial, onSave, onClose }) {
  const { dataset, cols } = useApp()
  const [item, setItem] = useState(initial || { id: uid(), name: '', formula: '', format: 'number', better: 'lower', enabled: true })
  const [check, setCheck] = useState(null)
  const [checking, setChecking] = useState(false)
  const [colSearch, setColSearch] = useState('')
  const ta = useRef(null)
  const help = HELP[kind]

  useEffect(() => {
    if (!item.formula.trim()) {
      setCheck(null)
      return
    }
    setChecking(true)
    const t = setTimeout(() => {
      api
        .analyze(dataset.id, 'formula_check', { kind, formula: item.formula, editing: kind === 'column' ? initial?.name : undefined })
        .then(setCheck)
        .catch((e) => setCheck({ ok: false, error: errMsg(e) }))
        .finally(() => setChecking(false))
    }, 400)
    return () => clearTimeout(t)
  }, [item.formula, kind, dataset.id, initial?.name])

  const insert = (text) => {
    const el = ta.current
    const f = item.formula
    const start = el ? el.selectionStart : f.length
    const end = el ? el.selectionEnd : f.length
    const next = f.slice(0, start) + text + f.slice(end)
    setItem({ ...item, formula: next })
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = start + text.length
      el.setSelectionRange(pos, pos)
    })
  }

  const columns = cols.all.filter((c) => c !== initial?.name && c.toLowerCase().includes(colSearch.toLowerCase()))
  const nameOk = kind === 'rule' || item.name.trim()
  const dup = kind !== 'rule' && (dataset[KIND[kind].field] || []).some((x) => x.name.toLowerCase() === item.name.trim().toLowerCase() && x.id !== item.id && x.name !== initial?.name)
  const canSave = nameOk && !dup && check?.ok && !checking

  return (
    <Modal
      title={`${initial ? 'Edit' : 'New'} ${KIND[kind].label.toLowerCase()}`}
      onClose={onClose}
      width={760}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!canSave} onClick={() => onSave({ ...item, name: item.name.trim() || item.formula })}>
            {initial ? 'Save' : 'Add'}
          </button>
        </>
      }
    >
      <div className="modal-body" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="full muted small">{help.what}</div>
        <Field label={kind === 'rule' ? 'Rule name (optional)' : 'Name'} className="full">
          <input className="input" value={item.name} onChange={(e) => setItem({ ...item, name: e.target.value })} placeholder={kind === 'measure' ? 'e.g. Rejection %' : kind === 'column' ? 'e.g. Total Rejection' : 'e.g. Exclude setup rows'} autoFocus />
          {dup && <span className="small" style={{ color: 'var(--critical)' }}>This name is already used.</span>}
        </Field>
        <Field label={kind === 'rule' ? 'Remove rows where…' : 'Formula'} className="full">
          <textarea ref={ta} className="input formula" rows={3} value={item.formula} onChange={(e) => setItem({ ...item, formula: e.target.value })} spellCheck={false} placeholder={help.examples[0][1]} />
        </Field>
        <div className="full formula-status">
          {checking && <span className="muted small">Checking…</span>}
          {!checking && check && !check.ok && <span className="small" style={{ color: 'var(--critical)' }}>✕ {check.error}</span>}
          {!checking && check?.ok && <Preview kind={kind} check={check} format={item.format} />}
        </div>
        <div className="full">
          <div className="field"><label>Insert a column</label></div>
          <input className="input" style={{ width: '100%', margin: '4px 0 6px' }} placeholder="Search columns…" value={colSearch} onChange={(e) => setColSearch(e.target.value)} />
          <div className="chips-box">
            {columns.map((c) => (
              <button key={c} className="tok col" onClick={() => insert(`[${c}]`)} title={cols.info[c]?.type}>{c}</button>
            ))}
          </div>
          <div className="field" style={{ marginTop: 10 }}><label>Insert a function</label></div>
          <div className="chips-box">
            {help.funcs.map((f) => (
              <button key={f} className="tok fn" onClick={() => insert(/[a-z]$/i.test(f) ? ` ${f} ` : f)}>{f}{f.endsWith('(') ? ')' : ''}</button>
            ))}
          </div>
        </div>
        {kind === 'measure' && (
          <>
            <Field label="Show as">
              <Seg value={item.format || 'number'} onChange={(format) => setItem({ ...item, format })} options={[{ value: 'number', label: 'Number' }, { value: 'percent', label: 'Percent %' }, { value: 'currency', label: 'Currency ₹' }]} />
            </Field>
            <Field label="Which direction is good?">
              <Seg value={item.better || 'lower'} onChange={(better) => setItem({ ...item, better })} options={[{ value: 'lower', label: 'Lower is better' }, { value: 'higher', label: 'Higher is better' }]} />
            </Field>
            <Field label={`Target (optional) — ${item.better === 'higher' ? 'at least' : 'at most'}`}>
              <input className="input" type="number" step="any" value={item.target ?? ''} onChange={(e) => setItem({ ...item, target: e.target.value === '' ? null : Number(e.target.value) })} placeholder={item.format === 'percent' ? 'e.g. 2 (= 2%)' : 'e.g. 1000'} />
            </Field>
            <div className="muted small" style={{ alignSelf: 'end' }}>With a target, KPI cards show on/off target, charts draw a target line and tables flag cells that miss it.</div>
          </>
        )}
        <div className="full examples">
          <div className="field"><label>Examples (click to use)</label></div>
          {help.examples.map(([t, f]) => (
            <button key={t} className="example" onClick={() => setItem({ ...item, formula: f, name: item.name || (kind === 'measure' && t.includes('%') ? t : item.name) })}>
              <span>{t}</span>
              <code>{f}</code>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}

function Preview({ kind, check, format }) {
  if (kind === 'rule') return <span className="small" style={{ color: 'var(--good)' }}>✓ Matches {check.rows.toLocaleString()} of {check.of.toLocaleString()} rows ({((check.rows / Math.max(check.of, 1)) * 100).toFixed(1)}%) — these will be removed.</span>
  if (kind === 'measure')
    return (
      <div className="small">
        <span style={{ color: 'var(--good)' }}>✓ Overall: <b>{fmtM(check.total, format)}</b></span>
        {check.by && <span className="muted"> · by {check.by.column}: {check.by.rows.map((r) => `${r.x} ${fmtM(r.value, format)}`).join(' · ')}</span>}
        {!check.additive && <div className="muted">Ratio/average measure — shown per group; not added up in stacked charts or Pareto.</div>}
      </div>
    )
  return (
    <span className="small" style={{ color: 'var(--good)' }}>
      ✓ {check.type} column · first values: {check.sample.slice(0, 6).map((v) => (v === null ? 'empty' : typeof v === 'number' ? fmt(v) : String(v))).join(', ')}
      {check.missing > 0 && <span className="muted"> · {check.missing.toLocaleString()} empty</span>}
    </span>
  )
}

function Section({ kind, items, onEdit, onDelete, onToggle, onNew, extra }) {
  const { dataset } = useApp()
  const errors = Object.fromEntries((dataset.logic_errors || []).filter((e) => e.kind === kind).map((e) => [e.name, e.error]))
  return (
    <Card
      title={<><span className="kind-ico">{KIND[kind].icon}</span> {KIND[kind].plural}</>}
      sub={HELP[kind].what}
      actions={<button className="btn sm primary" onClick={onNew}><Icon name="plus" size={13} /> New</button>}
    >
      {!items.length ? (
        <div className="muted small" style={{ padding: '6px 2px' }}>None yet.</div>
      ) : (
        <div className="table-wrap">
          <table className="t logic">
            <tbody>
              {items.map((it, i) => (
                <tr key={it.id || it.name} className={it.enabled === false ? 'off' : ''}>
                  <td style={{ width: 34 }}>
                    <label className="switch" title={it.enabled === false ? 'Turned off' : 'Turned on'}>
                      <input type="checkbox" checked={it.enabled !== false} onChange={() => onToggle(i)} />
                      <span />
                    </label>
                  </td>
                  <td>
                    <b>{it.name}</b>
                    {kind === 'measure' && (
                      <span style={{ marginLeft: 6 }}>
                        {it.format === 'percent' && <span className="badge neutral">%</span>}{' '}
                        <span className={`badge ${it.better === 'higher' ? 'good' : 'warn'}`}>{it.better === 'higher' ? '↑ higher is better' : '↓ lower is better'}</span>
                        {it.target != null && it.target !== '' && <span className="badge neutral" style={{ marginLeft: 4 }}>🎯 target {it.better === 'higher' ? '≥' : '≤'} {fmtM(Number(it.target), it.format)}</span>}
                      </span>
                    )}
                    {kind === 'rule' && dataset.rule_counts?.[it.name] != null && it.enabled !== false && (
                      <span className="badge warn" style={{ marginLeft: 6 }}>{dataset.rule_counts[it.name].toLocaleString()} rows removed</span>
                    )}
                    {errors[it.name] && <div className="small" style={{ color: 'var(--critical)' }}>⚠ {errors[it.name]}</div>}
                    <div><code className="formula-inline">{it.formula}</code></div>
                  </td>
                  <td style={{ width: 70, textAlign: 'right' }}>
                    <button className="btn ghost icon" title="Edit" onClick={() => onEdit(i)}><Icon name="edit" size={14} /></button>
                    <button className="btn ghost icon" title="Delete" onClick={() => onDelete(i)}><Icon name="trash" size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {extra}
    </Card>
  )
}

export default function Metrics() {
  const { dataset, saveLogic, busy } = useApp()
  const { data: sug, loading } = useAnalysis(dataset.id, 'suggest', {})
  const [editing, setEditing] = useState(null) // {kind, index|null}

  const lists = {
    column: dataset.calc_columns || [],
    measure: dataset.measures || [],
    rule: dataset.rules || [],
  }

  const save = (kind, list, msg) => saveLogic({ [KIND[kind].field]: list }, msg)

  const addSuggestions = (items) => {
    const next = { column: [...lists.column], measure: [...lists.measure], rule: [...lists.rule] }
    const have = (k, n) => next[k].some((x) => x.name.toLowerCase() === n.toLowerCase())
    const all = sug?.items || []
    const addOne = (it) => {
      if (have(it.kind, it.name)) return
      // a measure needs the calculated columns it refers to
      if (it.kind !== 'column') {
        all.filter((c) => c.kind === 'column' && it.formula.includes(`[${c.name}]`)).forEach(addOne)
      }
      const { kind, why, group, ...rest } = it
      next[kind].push({ id: uid(), enabled: true, ...rest, description: why })
    }
    items.forEach(addOne)
    saveLogic({ calc_columns: next.column, measures: next.measure, rules: next.rule }, `Added ${items.length} item${items.length > 1 ? 's' : ''}`)
  }

  const groups = useMemo(() => {
    const g = {}
    ;(sug?.items || []).forEach((it) => {
      ;(g[it.group || 'Suggested'] = g[it.group || 'Suggested'] || []).push(it)
    })
    return g
  }, [sug])

  const ed = editing && { ...editing, initial: editing.index != null ? lists[editing.kind][editing.index] : null }

  return (
    <div style={{ opacity: busy ? 0.6 : 1, transition: 'opacity .2s', pointerEvents: busy ? 'none' : undefined }}>
      <div className="explain">
        <div>
          <b>Teach the dashboard your business logic.</b> Combine columns, define the numbers that matter (Rejection %, Yield, Margin %…) and remove rows that shouldn't count.
          Everything you add here is available in KPI cards, charts, trends, Pareto, root cause and the 3D map.
        </div>
      </div>

      {loading && !sug && <Loading height={120} />}
      {sug?.items?.length > 0 && (
        <div className="smart" style={{ marginBottom: 18 }}>
          <div className="smart-inner">
            <div className="smart-head">
              <span className="spark-ico">✦</span>
              <div style={{ flex: 1 }}>
                <div className="card-title">Suggested for your data {sug.domain && <span className="badge good" style={{ marginLeft: 6 }}>Detected: {sug.domains.join(' + ')}</span>}</div>
                <div className="card-sub">Based on your column names. Check the formulas, then add the ones that fit.</div>
              </div>
              <button className="btn primary" onClick={() => addSuggestions(sug.items)}>Add all {sug.items.length}</button>
            </div>
            {Object.entries(groups).map(([g, items]) => (
              <div key={g} style={{ marginTop: 6 }}>
                <div className="side-label" style={{ padding: '6px 0' }}>{g}</div>
                <div className="sug-grid">
                  {items.map((it) => (
                    <div className="sug" key={it.kind + it.name}>
                      <div className="sug-top">
                        <span className={`badge ${KIND[it.kind].badge}`}>{KIND[it.kind].icon} {KIND[it.kind].label}</span>
                        <b>{it.name}</b>
                        <span className="spacer" />
                        <button className="btn sm" onClick={() => addSuggestions([it])}>+ Add</button>
                      </div>
                      <code className="formula-inline">{it.formula}</code>
                      <div className="muted small">{it.why}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {sug && !sug.items.length && !lists.measure.length && (
        <Card><Empty>No ready-made suggestions for these column names. Create your own measures below — the examples in the editor show the most common patterns.</Empty></Card>
      )}

      <div className="grid">
        {['measure', 'column', 'rule'].map((k) => (
          <div className={k === 'measure' ? 'span-12' : 'span-6'} key={k}>
            <Section
              kind={k}
              items={lists[k]}
              onNew={() => setEditing({ kind: k, index: null })}
              onEdit={(i) => setEditing({ kind: k, index: i })}
              onDelete={(i) => save(k, lists[k].filter((_, j) => j !== i), `${KIND[k].label} removed`)}
              onToggle={(i) => save(k, lists[k].map((x, j) => (j === i ? { ...x, enabled: x.enabled === false } : x)), 'Updated')}
              extra={k === 'measure' && lists.measure.some((m) => !isAdditiveFormula(m.formula)) ? (
                <div className="muted small" style={{ marginTop: 8 }}>Tip: on the Overview, click <b>Reset layout</b> to rebuild the dashboard around your measures.</div>
              ) : null}
            />
          </div>
        ))}
      </div>

      {ed && (
        <Editor
          kind={ed.kind}
          initial={ed.initial}
          onClose={() => setEditing(null)}
          onSave={(item) => {
            const list = lists[ed.kind]
            const next = ed.index != null ? list.map((x, j) => (j === ed.index ? item : x)) : [...list, item]
            save(ed.kind, next, `${KIND[ed.kind].label} “${item.name}” saved`)
            setEditing(null)
          }}
        />
      )}
    </div>
  )
}
