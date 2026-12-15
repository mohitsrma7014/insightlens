import { useState } from 'react'
import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt, periodRange } from '../lib/format'
import { Card, ColumnChips, Empty, ErrorBox, Field, FreqPicker, Loading, MetricPicker, Seg, Select } from '../components/ui'
import { AnomalyChart } from '../components/charts'
import { guessMetric } from '../lib/guess'

export default function Anomalies() {
  const { dataset, cols, filters, addFilter } = useApp()
  const [date, setDate] = useState(cols.datetime[0])
  const [metric, setMetric] = useState(() => guessMetric(cols))
  const [freq, setFreq] = useState('W')
  const [threshold, setThreshold] = useState(3)
  const [exclude, setExclude] = useState([])

  const { data, loading, error } = useAnalysis(dataset.id, 'anomalies', { date, metric, freq, threshold, exclude, filters }, !!date)

  if (!cols.datetime.length) return <Empty>Anomaly detection needs a date column. Change a column’s type to “datetime” in the Data tab if needed.</Empty>

  return (
    <>
      <div className="controls">
        <Field label="Date column"><Select value={date} onChange={setDate} options={cols.datetime} /></Field>
        <MetricPicker value={metric} onChange={setMetric} />
        <FreqPicker value={freq} onChange={setFreq} />
        <Field label="Sensitivity">
          <Seg value={threshold} onChange={setThreshold} options={[{ value: 2.5, label: 'High' }, { value: 3, label: 'Medium' }, { value: 4, label: 'Low' }]} />
        </Field>
        <Field label="Don’t use for explanations">
          <ColumnChips options={cols.category} selected={exclude} onChange={setExclude} />
        </Field>
      </div>
      {error && <ErrorBox error={error} />}
      {data?.message && <Empty>{data.message}</Empty>}
      {loading && !data && <Loading height={320} />}
      {data?.rows?.length > 0 && (
        <div className="grid" style={{ opacity: loading ? 0.55 : 1 }}>
          <div className="span-12">
            <Card title={`${data.metric_label} per ${data.freq_label?.toLowerCase()}`} sub={`${data.anomalies.length} unusual ${data.freq_label?.toLowerCase()}${data.anomalies.length === 1 ? '' : 's'} found · compared with a rolling median`}>
              <AnomalyChart rows={data.rows} valueLabel={data.metric_label} />
            </Card>
          </div>
          {!data.anomalies.length && (
            <div className="span-12"><Empty>No unusual periods at this sensitivity. Try “High” or a different time grain.</Empty></div>
          )}
          {data.anomalies.map((a) => (
            <div className="span-6" key={a.x}>
              <Card
                title={<>{a.direction === 'spike' ? <span className="badge critical">▲ Spike</span> : <span className="badge warn">▼ Drop</span>} &nbsp;{data.freq_label} of {a.x}</>}
                sub={`${fmt(a.value)} vs ~${fmt(a.baseline)} expected${a.change_pct != null ? ` (${a.change_pct > 0 ? '+' : ''}${a.change_pct.toFixed(0)}%)` : ''}`}
                actions={<button className="btn sm" onClick={() => addFilter({ column: date, op: 'date_between', value: periodRange(a.x, data.freq) })}>Investigate period</button>}
              >
                <div className="muted small" style={{ marginBottom: 6 }}>Biggest differences from a typical {data.freq_label?.toLowerCase()}:</div>
                <div className="table-wrap">
                  <table className="t">
                    <thead><tr><th>Factor</th><th>Value</th><th className="n">This period</th><th className="n">Typical</th><th className="n">Difference</th></tr></thead>
                    <tbody>
                      {a.contributors.map((c, i) => (
                        <tr key={i}>
                          <td className="muted">{c.column}</td>
                          <td><b>{c.value}</b></td>
                          <td className="n">{fmt(c.current)}</td>
                          <td className="n">{fmt(c.typical)}</td>
                          <td className={`n ${c.delta > 0 ? 'up' : 'down'}`}>{c.delta > 0 ? '+' : ''}{fmt(c.delta)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
