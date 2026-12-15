import { useMemo, useState } from 'react'
import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt, metricLabel, periodRange } from '../lib/format'
import { seriesColors } from '../lib/palette'
import { Card, Empty, ErrorBox, Field, Icon, Loading, MetricPicker, Modal, Select } from '../components/ui'
import { ChartTable, SeriesChart } from '../components/charts'

const AVG_WORDS = ['temp', 'rate', '%', 'pct', 'percent', 'ratio', 'score', 'price', 'avg', 'average', 'age', 'speed', 'pressure', 'humidity', 'efficiency', 'yield', 'oee', 'level', 'index', 'rating']
const defaultAgg = (c) => (AVG_WORDS.some((w) => c.toLowerCase().includes(w)) ? 'mean' : 'sum')
const uid = () => Math.random().toString(36).slice(2, 9)

export function defaultLayout(cols) {
  const items = [{ kind: 'kpi', id: uid(), agg: 'count' }]
  cols.numeric.slice(0, 4).forEach((c) => items.push({ kind: 'kpi', id: uid(), column: c, agg: defaultAgg(c) }))

  const mainMetric = cols.numeric.find((c) => defaultAgg(c) === 'sum')
  const metric = { agg: 'count' }
  if (cols.datetime.length) {
    items.push({ kind: 'chart', id: uid(), title: `Rows over time`, type: 'area', x: cols.datetime[0], metric, size: 12 })
    if (mainMetric) items.push({ kind: 'chart', id: uid(), title: `${mainMetric} over time`, type: 'line', x: cols.datetime[0], metric: { column: mainMetric, agg: 'sum' }, size: 12 })
  }
  const goodCats = cols.category.filter((c) => {
    const u = cols.info[c].unique
    return u >= 2 && u <= 40
  })
  goodCats.slice(0, 4).forEach((c) => {
    items.push({ kind: 'chart', id: uid(), title: mainMetric ? `${mainMetric} by ${c}` : `Rows by ${c}`, type: cols.info[c].unique > 6 ? 'hbar' : 'bar', x: c, metric: mainMetric ? { column: mainMetric, agg: 'sum' } : metric, size: 6, limit: 12 })
  })
  if (goodCats.length >= 2) {
    items.push({ kind: 'chart', id: uid(), title: `${goodCats[0]} split by ${goodCats[1]}`, type: 'stacked', x: goodCats[0], split: goodCats[1], metric, size: 12, limit: 12 })
  }
  if (cols.numeric[0]) {
    items.push({ kind: 'chart', id: uid(), title: `Distribution of ${cols.numeric[0]}`, type: 'bar', x: cols.numeric[0], metric, size: 6 })
  }
  return items
}

function KpiRow({ items, onRemove, onAdd }) {
  const { dataset, filters } = useApp()
  const { data } = useAnalysis(dataset.id, 'kpis', { items: items.map((k) => ({ column: k.column, agg: k.agg })), filters })
  return (
    <div className="kpi-row">
      {items.map((k, i) => (
        <div className="card kpi" key={k.id}>
          <div className="label" title={k.label || metricLabel(k)}>{k.label || (k.agg === 'count' ? 'Rows' : metricLabel(k))}</div>
          <div className="value">{data ? fmt(data.values[i]) : '…'}</div>
          <div className="sub">
            {k.agg === 'count' && filters.length ? `of ${dataset.rows.toLocaleString()} total` : k.agg === 'count' ? 'all rows' : ' '}
          </div>
          <button className="btn ghost icon x" onClick={() => onRemove(k.id)} aria-label="Remove KPI">
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
      <div className="card kpi add" onClick={onAdd} role="button" tabIndex={0}>
        <span><Icon name="plus" /> Add KPI</span>
      </div>
    </div>
  )
}

function KpiBuilder({ onSave, onClose }) {
  const [m, setM] = useState({ agg: 'count' })
  const [label, setLabel] = useState('')
  return (
    <Modal title="Add KPI card" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => onSave({ kind: 'kpi', id: uid(), ...m, label: label || undefined })}>Add KPI</button></>}>
      <div className="modal-body">
        <MetricPicker value={m} onChange={setM} />
        <Field label="Label (optional)" className="full">
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={metricLabel(m)} />
        </Field>
      </div>
    </Modal>
  )
}

const TYPES = [
  { value: 'bar', label: 'Bar' },
  { value: 'hbar', label: 'H-Bar' },
  { value: 'stacked', label: 'Stacked' },
  { value: 'line', label: 'Line' },
  { value: 'area', label: 'Area' },
]

export function ChartBuilder({ initial, onSave, onClose }) {
  const { cols } = useApp()
  const [c, setC] = useState(
    initial || { kind: 'chart', id: uid(), title: '', type: 'bar', x: cols.category[0] || cols.all[0], metric: { agg: 'count' }, split: null, limit: 12, size: 6 },
  )
  const set = (patch) => setC((p) => ({ ...p, ...patch }))
  const xOptions = [...cols.category, ...cols.datetime, ...cols.numeric].map((n) => ({ value: n, label: `${n} · ${cols.info[n].type}` }))
  const autoTitle = `${metricLabel(c.metric)} by ${c.x}${c.split ? ` and ${c.split}` : ''}`
  return (
    <Modal
      title={initial ? 'Edit chart' : 'Add chart'}
      onClose={onClose}
      width={600}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!c.x} onClick={() => onSave({ ...c, title: c.title || autoTitle })}>{initial ? 'Save' : 'Add chart'}</button></>}
    >
      <div className="modal-body">
        <Field label="Chart type" className="full">
          <div className="type-pick">
            {TYPES.map((t) => (
              <button key={t.value} className={c.type === t.value ? 'on' : ''} onClick={() => set({ type: t.value })}>{t.label}</button>
            ))}
          </div>
        </Field>
        <Field label="Group by (X axis)">
          <Select value={c.x} onChange={(x) => set({ x })} options={xOptions} />
        </Field>
        <Field label="Split by (series)">
          <Select value={c.split} onChange={(split) => set({ split })} options={cols.category.filter((n) => n !== c.x)} allowEmpty placeholder="— No split —" />
        </Field>
        <MetricPicker value={c.metric} onChange={(metric) => set({ metric })} />
        <Field label="Show top">
          <Select value={String(c.limit || 12)} onChange={(v) => set({ limit: Number(v) })} options={['5', '8', '12', '20', '30', '50'].map((v) => ({ value: v, label: `${v} values` }))} />
        </Field>
        <Field label="Width">
          <Select value={String(c.size || 6)} onChange={(v) => set({ size: Number(v) })} options={[{ value: '4', label: 'One third' }, { value: '6', label: 'Half' }, { value: '8', label: 'Two thirds' }, { value: '12', label: 'Full width' }]} />
        </Field>
        <Field label="Title" className="full">
          <input className="input" value={c.title} onChange={(e) => set({ title: e.target.value })} placeholder={autoTitle} />
        </Field>
      </div>
    </Modal>
  )
}

function ChartCard({ item, onEdit, onRemove, onMove, onDuplicate }) {
  const { dataset, filters, addFilter, pal, profile, cols } = useApp()
  const [showTable, setShowTable] = useState(false)
  const body = { x: item.x, metric: item.metric, split: item.split || null, limit: item.limit || 12, freq: 'auto', filters }
  const { data, loading, error } = useAnalysis(dataset.id, 'chart', body)

  const colors = useMemo(() => {
    if (!data) return {}
    return item.split ? seriesColors(pal, data.keys, item.split, profile) : { value: pal.series[0] }
  }, [data, item.split, pal, profile])

  const xType = cols.info[item.x]?.type
  const onSelect =
    xType === 'category'
      ? (v) => v !== 'Other' && addFilter({ column: item.x, op: 'in', value: [String(v)] })
      : xType === 'datetime' && data?.freq
        ? (v) => addFilter({ column: item.x, op: 'date_between', value: periodRange(v, data.freq) })
        : null
  // Time on X should read as a line unless the user chose bars on purpose
  const type = xType === 'datetime' && item.type === 'hbar' ? 'bar' : item.type

  return (
    <div className={`span-${item.size || 6}`}>
      <Card
        title={item.title}
        sub={data ? `${data.metric_label}${data.freq ? ` · per ${{ D: 'day', W: 'week', M: 'month', Q: 'quarter', Y: 'year' }[data.freq]}` : ''}${data.total_categories > data.shown ? ` · top ${data.shown} of ${data.total_categories}` : ''}` : null}
        actions={
          <>
            <button className="btn ghost icon" title={showTable ? 'Show chart' : 'Show table'} onClick={() => setShowTable(!showTable)}><Icon name={showTable ? 'chart' : 'table'} size={15} /></button>
            <button className="btn ghost icon" title="Move earlier" onClick={() => onMove(-1)}><Icon name="left" size={15} /></button>
            <button className="btn ghost icon" title="Move later" onClick={() => onMove(1)}><Icon name="right" size={15} /></button>
            <button className="btn ghost icon" title="Duplicate" onClick={onDuplicate}><Icon name="copy" size={15} /></button>
            <button className="btn ghost icon" title="Edit chart" onClick={onEdit}><Icon name="edit" size={15} /></button>
            <button className="btn ghost icon" title="Remove chart" onClick={onRemove}><Icon name="trash" size={15} /></button>
          </>
        }
      >
        {error && <ErrorBox error={error} />}
        {loading && !data && <Loading />}
        {data && !data.rows.length && <Empty>No data for the current filters.</Empty>}
        {data && data.rows.length > 0 && (
          <div style={{ opacity: loading ? 0.5 : 1, transition: 'opacity .2s' }}>
            {showTable ? (
              <ChartTable rows={data.rows} keys={data.keys} xLabel={item.x} valueLabel={data.metric_label} />
            ) : (
              <SeriesChart rows={data.rows} keys={data.keys} type={type} colors={colors} onSelect={onSelect} valueLabel={data.metric_label} height={item.size >= 12 ? 300 : 260} />
            )}
          </div>
        )}
      </Card>
    </div>
  )
}

function Highlights() {
  const { dataset, filters } = useApp()
  const { data } = useAnalysis(dataset.id, 'overview', { filters })
  if (!data?.highlights?.length) return null
  return (
    <Card title="Quick highlights" sub="Auto-generated from the current selection">
      <ul className="insights">
        {data.highlights.map((h, i) => (
          <li key={i}><span className="num">{i + 1}</span><span>{h.text}</span></li>
        ))}
      </ul>
    </Card>
  )
}

export default function Overview() {
  const { dataset, cols, saveLayout } = useApp()
  const layout = useMemo(() => (dataset.layout?.length ? dataset.layout : defaultLayout(cols)), [dataset.layout, cols])
  const kpis = layout.filter((i) => i.kind === 'kpi')
  const charts = layout.filter((i) => i.kind === 'chart')
  const [editing, setEditing] = useState(null) // chart item | 'new'
  const [addingKpi, setAddingKpi] = useState(false)

  const save = (next) => saveLayout(next)
  const replace = (item) => save(layout.some((i) => i.id === item.id) ? layout.map((i) => (i.id === item.id ? item : i)) : [...layout, item])
  const remove = (id) => save(layout.filter((i) => i.id !== id))
  const move = (id, dir) => {
    const ch = [...charts]
    const idx = ch.findIndex((c) => c.id === id)
    const to = idx + dir
    if (to < 0 || to >= ch.length) return
    ;[ch[idx], ch[to]] = [ch[to], ch[idx]]
    save([...kpis, ...ch])
  }

  return (
    <>
      <KpiRow items={kpis} onRemove={remove} onAdd={() => setAddingKpi(true)} />
      <Highlights />
      <div className="section-title">
        Charts
        <span className="muted small" style={{ fontWeight: 400 }}>Click any bar to drill down · layout is saved per file</span>
        <span className="spacer" />
        <button className="btn sm ghost" onClick={() => save(defaultLayout(cols))}>Reset layout</button>
        <button className="btn sm primary" onClick={() => setEditing('new')}><Icon name="plus" size={14} /> Add chart</button>
      </div>
      <div className="grid">
        {charts.map((c) => (
          <ChartCard
            key={c.id}
            item={c}
            onEdit={() => setEditing(c)}
            onRemove={() => remove(c.id)}
            onMove={(d) => move(c.id, d)}
            onDuplicate={() => save([...layout, { ...c, id: uid(), title: `${c.title} (copy)` }])}
          />
        ))}
        {!charts.length && <div className="span-12"><Empty>No charts yet. Click “Add chart” to build one.</Empty></div>}
      </div>
      {editing && <ChartBuilder initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSave={(item) => { replace(item); setEditing(null) }} />}
      {addingKpi && <KpiBuilder onClose={() => setAddingKpi(false)} onSave={(k) => { save([...kpis, k, ...charts]); setAddingKpi(false) }} />}
    </>
  )
}
