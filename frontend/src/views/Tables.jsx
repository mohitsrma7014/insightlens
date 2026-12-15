import { useMemo, useState } from 'react'
import { measuresOf, useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { api, blobError } from '../lib/api'
import { downloadBlob, fmtM, isAdditiveFormula, metricLabel } from '../lib/format'
import { Card, Empty, ErrorBox, Field, Icon, Loading, MetricPicker, Modal, Seg, Select } from '../components/ui'

const uid = () => Math.random().toString(36).slice(2, 9)
const GRAINS = [{ value: 'D', label: 'Day' }, { value: 'W', label: 'Week' }, { value: 'M', label: 'Month' }, { value: 'Q', label: 'Quarter' }, { value: 'Y', label: 'Year' }]

/* ---------------------------------------------------------------- helpers */
function dimLabel(d) {
  if (!d) return ''
  return d.freq ? `${d.column} (${GRAINS.find((g) => g.value === d.freq)?.label || d.freq})` : d.column
}

function measureDef(dataset, v) {
  return v?.measure ? (dataset.measures || []).find((m) => m.name === v.measure) : null
}

export function suggestedTables(cols, dataset) {
  const ms = measuresOf(dataset)
  const ratio = ms.find((m) => !isAdditiveFormula(m.formula) && m.better === 'lower') || ms.find((m) => !isAdditiveFormula(m.formula))
  const cats = cols.category.filter((c) => cols.info[c].unique >= 2 && cols.info[c].unique <= 40).sort((a, b) => cols.info[b].unique - cols.info[a].unique)
  const small = [...cats].sort((a, b) => cols.info[a].unique - cols.info[b].unique)
  const out = []
  const values = ms.length ? ms.slice(0, 4).map((m) => ({ measure: m.name })) : [{ agg: 'count' }, ...cols.numeric.slice(0, 2).map((c) => ({ column: c, agg: 'sum' }))]
  if (ratio && cats[0] && small[0] && small[0] !== cats[0]) {
    out.push({ title: `${ratio.name} — ${cats[0]} × ${small[0]}`, rows: [{ column: cats[0] }], columns: { column: small[0] }, values: [{ measure: ratio.name }], heat: true, totals: true })
  }
  if (cols.datetime[0]) out.push({ title: 'Monthly summary', rows: [{ column: cols.datetime[0], freq: 'M' }], values, heat: true, totals: true, sort: 'label' })
  if (cats[0]) out.push({ title: `${cats[0]} summary`, rows: [{ column: cats[0] }], values, heat: true, totals: true })
  if (cats[1] && cats[0]) out.push({ title: `${cats[0]} by ${cats[1]}`, rows: [{ column: cats[0] }, { column: cats[1] }], values: values.slice(0, 2), heat: true, totals: true, limit: 100 })
  return out
}

/* ---------------------------------------------------------------- pivot view */
/** Green = better than the overall total, red = worse; stronger colour = further away. */
function heatColor(v, lo, hi, mid, lowerBetter) {
  if (v == null || hi === lo) return null
  if (mid == null || mid < lo || mid > hi) mid = (lo + hi) / 2
  let worse = v > mid ? (v - mid) / Math.max(hi - mid, 1e-12) : -(mid - v) / Math.max(mid - lo, 1e-12)
  if (!lowerBetter) worse = -worse
  const a = Math.min(1, Math.abs(worse)) * 0.55
  if (a < 0.04) return null
  return worse > 0 ? `rgba(235, 98, 99, ${a})` : `rgba(83, 197, 86, ${a})`
}

export function PivotView({ table, data, maxHeight = 520 }) {
  const { dataset, addFilter } = useApp()
  const nr = data.row_names.length
  const better = (table.values || []).map((v) => measureDef(dataset, v)?.better || 'lower')
  const targets = (table.values || []).map((v) => {
    const t = measureDef(dataset, v)?.target
    return t === '' || t == null ? null : Number(t)
  })
  const ranges = useMemo(() => {
    return data.value_labels.map((_, vi) => {
      const idx = data.headers.map((h, j) => (h.value_index === vi ? j : -1)).filter((j) => j >= 0)
      const vals = data.rows.flatMap((r) => idx.map((j) => r.cells[j])).filter((v) => v != null)
      return vals.length ? [Math.min(...vals), Math.max(...vals)] : [0, 0]
    })
  }, [data])
  const fmtCell = (v, vi) => fmtM(v, data.formats[vi])
  const offTarget = (v, vi) => targets[vi] != null && v != null && (better[vi] === 'higher' ? v < targets[vi] : v > targets[vi])

  // group header for multi-value + columns
  const groups = []
  if (data.has_columns) {
    data.headers.forEach((h) => {
      const g = groups[groups.length - 1]
      if (g && g.label === h.group) g.span++
      else groups.push({ label: h.group, span: 1 })
    })
  }

  return (
    <div className="table-wrap" style={{ maxHeight }}>
      <table className="t pivot">
        <thead>
          {data.has_columns && (
            <tr>
              <th colSpan={nr} />
              {groups.map((g, i) => <th key={i} colSpan={g.span} className="grp">{g.label}{data.col_name ? ` · by ${data.col_name}` : ''}</th>)}
              <th colSpan={data.value_labels.length} className="grp">Total</th>
            </tr>
          )}
          <tr>
            {data.row_names.map((n, i) => <th key={i}>{dimLabel(table.rows?.[i]) || n}</th>)}
            {data.headers.map((h, j) => (
              <th key={j} className="n">
                {h.label}
                {!data.has_columns && targets[h.value_index] != null && <div className="tgt">target {better[h.value_index] === 'higher' ? '≥' : '≤'} {fmtCell(targets[h.value_index], h.value_index)}</div>}
              </th>
            ))}
            {data.has_columns && data.value_labels.map((l, i) => <th key={`t${i}`} className="n">{l}</th>)}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, ri) => (
            <tr key={ri}>
              {r.keys.map((k, i) => (
                <td key={i} className="pk">
                  {i === 0 && table.rows?.[0] && !table.rows[0].freq ? (
                    <button className="link" title="Filter dashboard to this value" onClick={() => addFilter({ column: table.rows[0].column, op: 'in', value: [k] })}>{k}</button>
                  ) : k}
                </td>
              ))}
              {r.cells.map((v, j) => {
                const vi = data.headers[j].value_index
                const mid = data.footer ? (data.has_columns ? data.footer.total[vi] : data.footer.cells[j]) : null
                const bg = table.heat !== false ? heatColor(v, ranges[vi][0], ranges[vi][1], mid, better[vi] !== 'higher') : null
                return (
                  <td key={j} className={`n ${offTarget(v, vi) ? 'off' : ''}`} style={bg ? { background: bg } : undefined} title={offTarget(v, vi) ? 'Off target' : undefined}>
                    {fmtCell(v, vi)}
                  </td>
                )
              })}
              {(r.total || []).map((v, i) => <td key={`t${i}`} className="n tot">{fmtCell(v, i)}</td>)}
            </tr>
          ))}
        </tbody>
        {data.footer && (
          <tfoot>
            <tr>
              <td colSpan={nr}>Total</td>
              {data.footer.cells.map((v, j) => <td key={j} className="n">{fmtCell(v, data.headers[j].value_index)}</td>)}
              {data.footer.total.map((v, i) => <td key={`t${i}`} className="n">{fmtCell(v, i)}</td>)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

/* ---------------------------------------------------------------- builder */
function DimPicker({ label, value, onChange, allowEmpty, exclude = [] }) {
  const { cols } = useApp()
  const options = [...cols.category, ...cols.datetime, ...cols.numeric]
    .filter((c) => !exclude.includes(c))
    .map((c) => ({ value: c, label: `${c} · ${cols.info[c].type}` }))
  const isDate = value && cols.info[value.column]?.type === 'datetime'
  return (
    <>
      <Field label={label}>
        <Select
          value={value?.column || null}
          onChange={(c) => onChange(c ? { column: c, ...(cols.info[c]?.type === 'datetime' ? { freq: 'M' } : {}) } : null)}
          options={options}
          allowEmpty={allowEmpty}
          placeholder={allowEmpty ? '— None —' : 'Choose…'}
        />
      </Field>
      {isDate && (
        <Field label="Group dates by">
          <Select value={value.freq || 'M'} onChange={(freq) => onChange({ ...value, freq })} options={GRAINS} />
        </Field>
      )}
    </>
  )
}

function TableBuilder({ initial, onSave, onClose }) {
  const { cols, dataset } = useApp()
  const firstMeasure = measuresOf(dataset)[0]
  const [t, setT] = useState(
    initial || { id: uid(), title: '', rows: [{ column: cols.category[0] || cols.all[0] }], columns: null, values: [firstMeasure ? { measure: firstMeasure.name } : { agg: 'count' }], totals: true, heat: true, sort: null, limit: 200 },
  )
  const set = (p) => setT((x) => ({ ...x, ...p }))
  const used = [...(t.rows || []).map((r) => r?.column), t.columns?.column].filter(Boolean)
  const auto = `${t.values.map(metricLabel).join(', ')} by ${t.rows.filter(Boolean).map(dimLabel).join(' & ')}${t.columns ? ` × ${dimLabel(t.columns)}` : ''}`
  return (
    <Modal
      title={initial ? 'Edit table' : 'New table'}
      onClose={onClose}
      width={720}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!t.rows[0]?.column || !t.values.length} onClick={() => onSave({ ...t, rows: t.rows.filter(Boolean), title: t.title || auto })}>{initial ? 'Save' : 'Create table'}</button></>}
    >
      <div className="modal-body">
        <div className="guide full">
          <b>Rows</b> = what each line of the table is (e.g. Machine, or Date by month). <b>Columns</b> = optional field spread across the top (e.g. Shift).
          <b> Values</b> = the numbers in the cells — add several. Totals are recalculated properly, so a % total is the true overall %, not a sum.
        </div>
        <DimPicker label="Rows" value={t.rows[0]} onChange={(d) => set({ rows: [d, t.rows[1]] })} exclude={used.filter((c) => c !== t.rows[0]?.column)} />
        <DimPicker label="Then by (optional)" value={t.rows[1]} allowEmpty onChange={(d) => set({ rows: [t.rows[0], d] })} exclude={used.filter((c) => c !== t.rows[1]?.column)} />
        <DimPicker label="Columns (optional)" value={t.columns} allowEmpty onChange={(d) => set({ columns: d })} exclude={used.filter((c) => c !== t.columns?.column)} />
        <div />
        <div className="full">
          <div className="field"><label>Values</label></div>
          {t.values.map((v, i) => (
            <div key={i} className="value-row">
              <MetricPicker label={`Value ${i + 1}`} value={v} onChange={(nv) => set({ values: t.values.map((x, j) => (j === i ? nv : x)) })} />
              {t.values.length > 1 && <button className="btn ghost icon" onClick={() => set({ values: t.values.filter((_, j) => j !== i) })} aria-label="Remove value"><Icon name="x" size={14} /></button>}
            </div>
          ))}
          {t.values.length < 6 && <button className="btn sm" onClick={() => set({ values: [...t.values, { agg: 'count' }] })}><Icon name="plus" size={13} /> Add value</button>}
        </div>
        <Field label="Sort rows">
          <Seg value={t.sort || 'auto'} onChange={(v) => set({ sort: v === 'auto' ? null : v })} options={[{ value: 'auto', label: 'Auto' }, { value: 'desc', label: 'Highest' }, { value: 'asc', label: 'Lowest' }, { value: 'label', label: 'A → Z' }]} />
        </Field>
        <Field label="Show rows">
          <Select value={String(t.limit || 200)} onChange={(v) => set({ limit: Number(v) })} options={['10', '20', '50', '100', '200', '500'].map((v) => ({ value: v, label: `Top ${v}` }))} />
        </Field>
        <Field label="Options" className="full">
          <div style={{ display: 'flex', gap: 18 }}>
            <label className="check"><input type="checkbox" checked={t.totals !== false} onChange={(e) => set({ totals: e.target.checked })} /> Totals</label>
            <label className="check"><input type="checkbox" checked={t.heat !== false} onChange={(e) => set({ heat: e.target.checked })} /> Colour good/bad values</label>
          </div>
        </Field>
        <Field label="Title" className="full">
          <input className="input" value={t.title} onChange={(e) => set({ title: e.target.value })} placeholder={auto} />
        </Field>
      </div>
    </Modal>
  )
}

/* ---------------------------------------------------------------- card */
function TableCard({ table, onEdit, onDelete, onDuplicate, notify }) {
  const { dataset, filters } = useApp()
  const body = { rows: table.rows, columns: table.columns || null, values: table.values, limit: table.limit || 200, sort: table.sort || null, totals: table.totals !== false, filters }
  const { data, loading, error } = useAnalysis(dataset.id, 'pivot', body)
  const [busy, setBusy] = useState(null)

  const download = async (fmt) => {
    setBusy(fmt)
    try {
      const spec = { title: table.title, sections: [{ type: 'table', table }] }
      const { blob, filename } = await api.report(dataset.id, fmt, { report: spec, filters })
      downloadBlob(blob, filename)
    } catch (e) {
      notify(await blobError(e))
    } finally {
      setBusy(null)
    }
  }
  const csv = () => {
    if (!data) return
    const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
    const head = [...data.row_names, ...data.headers.map((h) => (data.has_columns ? `${h.group} - ${h.label}` : h.label)), ...(data.has_columns ? data.value_labels.map((l) => `Total ${l}`) : [])]
    const lines = [head, ...data.rows.map((r) => [...r.keys, ...r.cells, ...(r.total || [])])]
    if (data.footer) lines.push(['Total', ...Array(data.row_names.length - 1).fill(''), ...data.footer.cells, ...data.footer.total])
    downloadBlob(new Blob(['﻿' + lines.map((l) => l.map(esc).join(',')).join('\n')], { type: 'text/csv' }), `${table.title}.csv`)
  }

  return (
    <Card
      title={table.title}
      sub={data ? `${data.rows.length}${data.truncated ? ` of ${data.total_rows}` : ''} rows${filters.length ? ' · current filters applied' : ''}` : ' '}
      actions={
        <>
          <button className="btn sm" disabled={!!busy} onClick={() => download('xlsx')} title="Download as a formatted Excel sheet">{busy === 'xlsx' ? '…' : <><Icon name="download" size={13} /> Excel</>}</button>
          <button className="btn sm" disabled={!!busy} onClick={() => download('pdf')}>{busy === 'pdf' ? '…' : 'PDF'}</button>
          <button className="btn sm ghost" onClick={csv}>CSV</button>
          <button className="btn ghost icon" title="Duplicate" onClick={onDuplicate}><Icon name="copy" size={14} /></button>
          <button className="btn ghost icon" title="Edit" onClick={onEdit}><Icon name="edit" size={14} /></button>
          <button className="btn ghost icon" title="Delete" onClick={onDelete}><Icon name="trash" size={14} /></button>
        </>
      }
    >
      {error && <ErrorBox error={error} />}
      {loading && !data && <Loading height={220} />}
      {data && (data.rows.length ? <div style={{ opacity: loading ? 0.6 : 1 }}><PivotView table={table} data={data} /></div> : <Empty>No rows for the current filters.</Empty>)}
    </Card>
  )
}

export default function Tables() {
  const { dataset, cols, saveTables, notify } = useApp()
  const tables = dataset.tables || []
  const [editing, setEditing] = useState(null)
  const suggestions = suggestedTables(cols, dataset)
  const save = (next, msg) => saveTables(next, msg)

  return (
    <>
      <div className="section-title" style={{ marginTop: 0 }}>
        Tables
        <span className="muted small" style={{ fontWeight: 400 }}>Build pivot tables, colour good/bad values, download as Excel, PDF or CSV. Saved per file.</span>
        <span className="spacer" />
        <button className="btn sm primary" onClick={() => setEditing('new')}><Icon name="plus" size={14} /> New table</button>
      </div>
      {suggestions.length > 0 && (
        <div className="picks" style={{ marginBottom: 16 }}>
          <span className="muted small" style={{ alignSelf: 'center' }}>Quick create:</span>
          {suggestions.map((s) => (
            <button key={s.title} className="pick" onClick={() => save([...tables, { ...s, id: uid() }], `Table “${s.title}” created`)}>+ {s.title}</button>
          ))}
        </div>
      )}
      {!tables.length && <Card><Empty>No tables yet. Use a quick-create button above or click <b>New table</b>.</Empty></Card>}
      <div className="grid">
        {tables.map((t, i) => (
          <div className="span-12" key={t.id || i}>
            <TableCard
              table={t}
              notify={notify}
              onEdit={() => setEditing(t)}
              onDelete={() => save(tables.filter((x) => x !== t), 'Table deleted')}
              onDuplicate={() => save([...tables.slice(0, i + 1), { ...t, id: uid(), title: `${t.title} (copy)` }, ...tables.slice(i + 1)], 'Table duplicated')}
            />
          </div>
        ))}
      </div>
      {editing && (
        <TableBuilder
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSave={(t) => {
            save(editing === 'new' ? [...tables, t] : tables.map((x) => (x === editing ? t : x)), `Table “${t.title}” saved`)
            setEditing(null)
          }}
        />
      )}
    </>
  )
}
