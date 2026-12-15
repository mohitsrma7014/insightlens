import { useState } from 'react'
import { measuresOf, useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt } from '../lib/format'
import { Card, Empty, ErrorBox, Field, Loading, MetricPicker, Select } from '../components/ui'
import { ParetoChart } from '../components/charts'

export default function Pareto() {
  const { dataset, cols, filters, addFilter } = useApp()
  const preferred = cols.category.find((c) => /defect|reason|cause|fault|error|issue|category|type|problem/i.test(c))
  const [column, setColumn] = useState(preferred || cols.category[0])
  const [metric, setMetric] = useState(() => {
    const m = measuresOf(dataset).find((x) => x.better === 'lower' && /^\s*=?\s*(SUM|COUNT|COUNTIF)\s*\(/i.test(x.formula) && !/[/*]/.test(x.formula))
    return m ? { measure: m.name } : { agg: 'count' }
  })
  const [limit, setLimit] = useState(20)

  const { data, loading, error } = useAnalysis(dataset.id, 'pareto', { column, metric, limit, filters }, !!column)

  if (!cols.category.length) return <Empty>No category columns found for Pareto analysis.</Empty>

  return (
    <>
      <div className="controls">
        <Field label="Analyse column"><Select value={column} onChange={setColumn} options={cols.category} /></Field>
        <MetricPicker value={metric} onChange={setMetric} additiveOnly />
        <Field label="Show top"><Select value={String(limit)} onChange={(v) => setLimit(Number(v))} options={['10', '20', '30', '50'].map((v) => ({ value: v, label: `${v} values` }))} /></Field>
      </div>
      {error && <ErrorBox error={error} />}
      {data?.insight && (
        <div className="stat-row">
          <div className="stat" style={{ gridColumn: 'span 3' }}>
            <div className="l">80/20 finding</div>
            <div className="v" style={{ fontSize: 16 }}>{data.insight}</div>
          </div>
          <div className="stat"><div className="l">Vital few</div><div className="v">{data.vital_few} <span className="muted small">of {data.total_categories}</span></div></div>
        </div>
      )}
      <div className="grid">
        <div className="span-12">
          <Card title={`Pareto of ${column}`} sub={data ? `${data.metric_label} · bars = share of total, line = cumulative share. Click a bar to filter.` : null}>
            {loading && !data && <Loading height={340} />}
            {data && !data.rows.length && <Empty>Nothing to rank for the current filters.</Empty>}
            {data?.rows?.length > 0 && (
              <div style={{ opacity: loading ? 0.5 : 1 }}>
                <ParetoChart rows={data.rows} onSelect={(v) => addFilter({ column, op: 'in', value: [String(v)] })} />
              </div>
            )}
          </Card>
        </div>
        {data?.rows?.length > 0 && (
          <div className="span-12">
            <Card title="Ranking">
              <div className="table-wrap" style={{ maxHeight: 420 }}>
                <table className="t">
                  <thead>
                    <tr><th className="n">#</th><th>{column}</th><th className="n">{data.metric_label}</th><th>Share of total</th><th className="n">Cumulative</th><th></th></tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r, i) => (
                      <tr key={r.x}>
                        <td className="n">{i + 1}</td>
                        <td><b style={{ fontWeight: r.vital ? 650 : 400 }}>{r.x}</b> {r.vital && <span className="badge critical">vital few</span>}</td>
                        <td className="n">{fmt(r.value, { compact: false })}</td>
                        <td><div className="bar-cell"><div className="track"><div className="fill" style={{ width: `${r.share}%` }} /></div><span className="small">{r.share.toFixed(1)}%</span></div></td>
                        <td className="n">{r.cumulative.toFixed(1)}%</td>
                        <td><button className="link small" onClick={() => addFilter({ column, op: 'in', value: [r.x] })}>Drill in</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        )}
      </div>
    </>
  )
}
