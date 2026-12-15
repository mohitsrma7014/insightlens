import { useMemo, useState } from 'react'
import { measuresOf, useApp } from '../lib/context'
import { api, blobError } from '../lib/api'
import { downloadBlob, isAdditiveFormula } from '../lib/format'
import { describeFilter } from '../components/FilterBar'
import { Card, Field, Icon, Select } from '../components/ui'
import { defaultLayout } from './Overview'

const uid = () => Math.random().toString(36).slice(2, 9)

const SECTION_INFO = {
  kpis: { icon: '▣', label: 'Key figures (KPIs)', hint: 'Your measures with targets and on/off-target status' },
  insights: { icon: '✦', label: 'Smart insights', hint: 'Biggest driver, risky combination, 80/20, trend, anomaly' },
  chart: { icon: '▮', label: 'Chart', hint: 'Any chart from your dashboard' },
  table: { icon: '▦', label: 'Table', hint: 'A saved table from the Tables tab' },
  rootcause: { icon: '◎', label: 'Root cause', hint: 'Top causes for a measure or problem' },
  quality: { icon: '⚠', label: 'Data quality', hint: 'Quality score, open issues and cleaning applied' },
  text: { icon: '¶', label: 'Note / comments', hint: 'Your own text, e.g. actions and owners' },
}

/** A complete report built from what the user already has (dashboard charts, tables, measures). */
export function defaultReport(dataset, cols) {
  const ms = measuresOf(dataset)
  const charts = (dataset.layout?.length ? dataset.layout : defaultLayout(cols, ms)).filter((i) => i.kind === 'chart').slice(0, 8)
  const main = ms.find((m) => m.better === 'lower' && !isAdditiveFormula(m.formula)) || ms[0]
  const sections = [{ id: uid(), type: 'kpis' }, { id: uid(), type: 'insights' }]
  charts.forEach((c) => sections.push({ id: uid(), type: 'chart', chart: c }))
  ;(dataset.tables || []).forEach((t) => sections.push({ id: uid(), type: 'table', table: t }))
  if (main) sections.push({ id: uid(), type: 'rootcause', target: { measure: main.name } })
  sections.push({ id: uid(), type: 'quality' })
  return { id: uid(), title: `${dataset.name.replace(/\.[^.]+$/, '')} — Report`, subtitle: '', include_data: false, sections }
}

export function useReportDownload() {
  const { dataset, filters, notify } = useApp()
  const [busy, setBusy] = useState(null)
  const run = async (report, fmt, useFilters = true) => {
    setBusy(fmt)
    try {
      const clean = { ...report, sections: report.sections.map(({ id, ...s }) => s) }
      const { blob, filename } = await api.report(dataset.id, fmt, { report: clean, filters: useFilters ? filters : [] })
      downloadBlob(blob, filename)
      notify(`${fmt === 'pdf' ? 'PDF' : 'Excel'} report downloaded`)
    } catch (e) {
      notify(await blobError(e))
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

function sectionTitle(s) {
  if (s.type === 'chart') return s.chart?.title || 'Chart'
  if (s.type === 'table') return s.table?.title || 'Table'
  if (s.type === 'rootcause') return `Root cause — ${s.target?.measure || s.target?.column || ''}`
  if (s.type === 'text') return s.title || 'Note'
  return SECTION_INFO[s.type].label
}

export default function Reports() {
  const { dataset, cols, filters, saveReports } = useApp()
  const saved = dataset.reports || []
  const [current, setCurrent] = useState(() => (saved[0] ? structuredClone(saved[0]) : defaultReport(dataset, cols)))
  const [useFilters, setUseFilters] = useState(true)
  const { busy, run } = useReportDownload()
  const ms = measuresOf(dataset)
  const charts = useMemo(() => (dataset.layout?.length ? dataset.layout : defaultLayout(cols, ms)).filter((i) => i.kind === 'chart'), [dataset.layout, cols, ms])
  const tables = dataset.tables || []
  const dirty = JSON.stringify(saved.find((r) => r.id === current.id)) !== JSON.stringify(current)

  const set = (p) => setCurrent((r) => ({ ...r, ...p }))
  const setSec = (id, p) => set({ sections: current.sections.map((s) => (s.id === id ? { ...s, ...p } : s)) })
  const move = (i, d) => {
    const s = [...current.sections]
    const j = i + d
    if (j < 0 || j >= s.length) return
    ;[s[i], s[j]] = [s[j], s[i]]
    set({ sections: s })
  }
  const add = (type) => {
    const base = { id: uid(), type }
    if (type === 'chart') base.chart = charts[0]
    if (type === 'table') base.table = tables[0]
    if (type === 'rootcause') base.target = ms[0] ? { measure: ms[0].name } : null
    if (type === 'text') Object.assign(base, { title: 'Notes', text: '' })
    set({ sections: [...current.sections, base] })
  }
  const saveCurrent = () => {
    const exists = saved.some((r) => r.id === current.id)
    saveReports(exists ? saved.map((r) => (r.id === current.id ? current : r)) : [...saved, current], `Report “${current.title}” saved`)
  }

  return (
    <div className="grid">
      <div className="span-8">
        <Card
          title="Report builder"
          sub="Pick what goes into the report, then download it as a PDF or a formatted Excel workbook (with native Excel charts)."
          actions={
            <>
              <button className="btn sm ghost" onClick={() => setCurrent(defaultReport(dataset, cols))} title="Start again from everything on your dashboard">Reset</button>
              <button className="btn sm" onClick={saveCurrent} disabled={!dirty}>{dirty ? 'Save' : 'Saved'}</button>
            </>
          }
        >
          <div className="report-meta">
            <Field label="Title"><input className="input" value={current.title} onChange={(e) => set({ title: e.target.value })} /></Field>
            <Field label="Subtitle (optional)"><input className="input" value={current.subtitle || ''} onChange={(e) => set({ subtitle: e.target.value })} placeholder="e.g. Plant 1 — December review" /></Field>
          </div>
          <ol className="sections">
            {current.sections.map((s, i) => (
              <li key={s.id} className="sec">
                <span className="sec-ico">{SECTION_INFO[s.type].icon}</span>
                <div className="sec-body">
                  <div className="sec-title">{sectionTitle(s)}</div>
                  {s.type === 'chart' && (
                    <Select
                      value={s.chart?.title}
                      onChange={(title) => setSec(s.id, { chart: chartOptions(charts, s.chart).find((c) => c.title === title) })}
                      options={chartOptions(charts, s.chart).map((c) => ({ value: c.title, label: c.title }))}
                    />
                  )}
                  {s.type === 'table' && (tables.length ? (
                    <Select value={s.table?.id} onChange={(id) => setSec(s.id, { table: tables.find((t) => t.id === id) })} options={tables.map((t) => ({ value: t.id, label: t.title }))} />
                  ) : <span className="muted small">No saved tables yet — create one in the Tables tab.</span>)}
                  {s.type === 'rootcause' && (
                    <Select
                      value={s.target?.measure ? `m:${s.target.measure}` : null}
                      onChange={(v) => setSec(s.id, { target: { measure: v.slice(2) } })}
                      options={ms.map((m) => ({ value: `m:${m.name}`, label: m.name }))}
                      placeholder="Choose a measure…"
                    />
                  )}
                  {s.type === 'text' && (
                    <>
                      <input className="input" style={{ marginBottom: 6 }} value={s.title || ''} onChange={(e) => setSec(s.id, { title: e.target.value })} placeholder="Heading" />
                      <textarea className="input" rows={3} style={{ height: 'auto', padding: 8, width: '100%' }} value={s.text || ''} onChange={(e) => setSec(s.id, { text: e.target.value })} placeholder="e.g. Actions: check CNC-07 spindle (owner: maintenance, due Friday)" />
                    </>
                  )}
                  {['kpis', 'insights', 'quality'].includes(s.type) && <div className="muted small">{SECTION_INFO[s.type].hint}</div>}
                </div>
                <div className="sec-actions">
                  <button className="btn ghost icon" onClick={() => move(i, -1)} title="Move up"><Icon name="left" size={14} /></button>
                  <button className="btn ghost icon" onClick={() => move(i, 1)} title="Move down"><Icon name="right" size={14} /></button>
                  <button className="btn ghost icon" onClick={() => set({ sections: current.sections.filter((x) => x.id !== s.id) })} title="Remove"><Icon name="trash" size={14} /></button>
                </div>
              </li>
            ))}
          </ol>
          <div className="field" style={{ marginTop: 12 }}><label>Add a section</label></div>
          <div className="picks">
            {Object.entries(SECTION_INFO).map(([k, v]) => (
              <button key={k} className="pick" onClick={() => add(k)} title={v.hint} disabled={(k === 'table' && !tables.length) || (k === 'rootcause' && !ms.length)}>
                {v.icon} {v.label}
              </button>
            ))}
          </div>
        </Card>
      </div>

      <div className="span-4">
        <Card title="Download">
          <div className="dl">
            <button className="btn primary big" disabled={!!busy || !current.sections.length} onClick={() => run(current, 'pdf', useFilters)}>
              {busy === 'pdf' ? 'Building PDF…' : <><Icon name="download" /> Download PDF</>}
            </button>
            <button className="btn primary big alt" disabled={!!busy || !current.sections.length} onClick={() => run(current, 'xlsx', useFilters)}>
              {busy === 'xlsx' ? 'Building Excel…' : <><Icon name="download" /> Download Excel</>}
            </button>
          </div>
          <label className="check" style={{ marginTop: 14 }}>
            <input type="checkbox" checked={useFilters} onChange={(e) => setUseFilters(e.target.checked)} /> Use current filters
          </label>
          <div className="muted small" style={{ margin: '4px 0 0 24px' }}>
            {filters.length ? filters.map(describeFilterText).join(' · ') : 'No filters — the report covers all data.'}
          </div>
          <label className="check" style={{ marginTop: 10 }}>
            <input type="checkbox" checked={!!current.include_data} onChange={(e) => set({ include_data: e.target.checked })} /> Add a sheet with the data rows (Excel)
          </label>
          <div className="muted small" style={{ marginTop: 14, lineHeight: 1.6 }}>
            <b>PDF</b>: landscape, print-ready, KPI cards, charts, colour-coded tables.<br />
            <b>Excel</b>: summary sheet + one sheet per chart (editable Excel chart) and per table (colour scales, totals, frozen headers).
          </div>
        </Card>
        {saved.length > 0 && (
          <Card title="Saved reports" className="mt">
            <div className="saved-list">
              {saved.map((r) => (
                <div key={r.id} className={`saved ${r.id === current.id ? 'on' : ''}`}>
                  <button className="link" onClick={() => setCurrent(structuredClone(r))}>{r.title}</button>
                  <span className="muted small">{r.sections.length} sections</span>
                  <span className="spacer" />
                  <button className="btn ghost icon" title="Delete" onClick={() => saveReports(saved.filter((x) => x.id !== r.id), 'Report deleted')}><Icon name="trash" size={13} /></button>
                </div>
              ))}
            </div>
            <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setCurrent({ ...defaultReport(dataset, cols), title: 'New report' })}><Icon name="plus" size={13} /> New report</button>
          </Card>
        )}
      </div>
    </div>
  )
}

/** Dashboard charts (matched by title, since auto-built charts get fresh ids) plus the section's own chart. */
function chartOptions(charts, current) {
  const list = current && !charts.some((c) => c.title === current.title) ? [current, ...charts] : charts
  return list.filter((c, i) => list.findIndex((x) => x.title === c.title) === i)
}

function describeFilterText(f) {
  return `${f.column}: ${describeFilter(f)}`
}
