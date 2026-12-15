import { useMemo, useState } from 'react'
import { measuresOf, useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt, fmtM, isAdditiveFormula } from '../lib/format'
import { seriesColors } from '../lib/palette'
import { Card, Empty, ErrorBox, Field, FreqPicker, Icon, Loading, MetricPicker, Select } from '../components/ui'
import { ChartTable, SeriesChart } from '../components/charts'

export default function Trends() {
  const { dataset, cols, filters, pal, profile } = useApp()
  const [date, setDate] = useState(cols.datetime[0])
  const [metric, setMetric] = useState(() => {
    const ms = measuresOf(dataset)
    const m = ms.find((x) => !isAdditiveFormula(x.formula)) || ms[0]
    return m ? { measure: m.name } : { agg: 'count' }
  })
  const [freq, setFreq] = useState('auto')
  const [split, setSplit] = useState(null)
  const [table, setTable] = useState(false)

  const { data, loading, error } = useAnalysis(dataset.id, 'trend', { date, metric, freq, split, filters }, !!date)

  const keys = useMemo(() => {
    if (!data) return []
    return split ? data.keys.filter((k) => k !== 'value') : ['value', 'moving_avg']
  }, [data, split])

  const colors = useMemo(() => {
    if (!data) return {}
    if (split) return seriesColors(pal, keys, split, profile)
    return { value: pal.series[0], moving_avg: pal.series[1] }
  }, [data, split, keys, pal, profile])

  if (!cols.datetime.length) {
    return <Empty>This sheet has no date column, so trends aren’t available. If a column holds dates, change its type to “datetime” in the Data tab.</Empty>
  }

  const s = data?.stats
  const rows = data?.rows?.map((r) => ({ ...r, ...(split ? {} : { [`moving_avg`]: r.moving_avg }) })) || []

  return (
    <>
      <div className="controls">
        <Field label="Date column"><Select value={date} onChange={setDate} options={cols.datetime} /></Field>
        <MetricPicker value={metric} onChange={setMetric} />
        <FreqPicker value={freq} onChange={setFreq} />
        <Field label="Compare by"><Select value={split} onChange={setSplit} options={cols.category} allowEmpty placeholder="— Total only —" /></Field>
      </div>

      {error && <ErrorBox error={error} />}
      {s && (
        <div className="stat-row">
          <div className="stat"><div className="l">Latest {data.freq_label?.toLowerCase()}</div><div className="v">{fmtM(s.last, data.metric_format)}</div></div>
          <div className="stat">
            <div className="l">Change first → latest</div>
            <div className="v">
              {data.metric_format === 'percent'
                ? `${s.last - s.first > 0 ? '+' : ''}${(s.last - s.first).toFixed(2)} pts`
                : s.change_pct == null ? '—' : `${s.change_pct > 0 ? '+' : ''}${s.change_pct.toFixed(1)}%`}
            </div>
          </div>
          <div className="stat">
            <div className="l">Overall direction</div>
            <div className="v" style={{ textTransform: 'capitalize' }}>
              {s.direction === 'rising' ? '↗ ' : s.direction === 'falling' ? '↘ ' : '→ '}{s.direction}
            </div>
          </div>
          <div className="stat"><div className="l">Peak</div><div className="v">{fmtM(s.peak.value, data.metric_format)} <span className="muted small">{s.peak.x}</span></div></div>
          <div className="stat"><div className="l">Lowest</div><div className="v">{fmtM(s.low.value, data.metric_format)} <span className="muted small">{s.low.x}</span></div></div>
        </div>
      )}

      <Card
        title={data ? `${data.metric_label} per ${data.freq_label?.toLowerCase()}` : 'Trend'}
        sub={split ? `Top 5 ${split} values` : 'Dashed: 3-period moving average'}
        actions={<button className="btn ghost icon" onClick={() => setTable(!table)} title="Toggle table"><Icon name={table ? 'chart' : 'table'} size={15} /></button>}
      >
        {loading && !data && <Loading height={340} />}
        {data && !rows.length && <Empty>No dated rows for the current filters.</Empty>}
        {data && rows.length > 0 && (
          <div style={{ opacity: loading ? 0.5 : 1 }}>
            {table ? (
              <ChartTable rows={rows} keys={keys} xLabel="Period" valueLabel={data.metric_label} format={data.metric_format} />
            ) : (
              <TrendChart rows={rows} keys={keys} colors={colors} split={split} label={data.metric_label} format={data.metric_format} target={(() => { const m = metric.measure && (dataset.measures || []).find((x) => x.name === metric.measure); return m && m.target != null && m.target !== '' ? Number(m.target) : null })()} />
            )}
          </div>
        )}
      </Card>
    </>
  )
}

function TrendChart({ rows, keys, colors, split, label, format, target }) {
  if (split) return <SeriesChart rows={rows} keys={keys} type="line" colors={colors} height={360} format={format} target={target} />
  // Total + moving average: rename keys for a clear legend
  const mapped = rows.map((r) => ({ x: r.x, [label]: r.value, 'Moving average': r.moving_avg }))
  return (
    <SeriesChart
      rows={mapped}
      keys={[label, 'Moving average']}
      type="line"
      colors={{ [label]: colors.value, 'Moving average': colors.moving_avg }}
      height={360}
      format={format}
      target={target}
    />
  )
}
