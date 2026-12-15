import { useEffect, useMemo, useState } from 'react'
import { measuresOf, useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt, fmtM, isAdditiveFormula } from '../lib/format'
import { Card, ColumnChips, Empty, ErrorBox, Field, Loading, Seg, Select } from '../components/ui'
import { SeriesChart } from '../components/charts'
import { badValue, guessTarget } from '../lib/guess'
import FactorMap from '../components/FactorMap'

export default function RootCause() {
  const { dataset, cols, filters, addFilter, pal } = useApp()
  const measures = useMemo(() => measuresOf(dataset), [dataset])
  // A user measure (e.g. Rejection %) is the best default "problem" when one exists
  const initial = useMemo(() => {
    const m = measures.find((x) => x.better === 'lower' && !isAdditiveFormula(x.formula)) || measures.find((x) => x.better === 'lower')
    return m ? { measure: m.name } : guessTarget(cols)
  }, [cols, measures])
  const [target, setTarget] = useState(initial)
  const mDef = target.measure ? measures.find((m) => m.name === target.measure) : null
  const [direction, setDirection] = useState(mDef?.better === 'higher' ? 'low' : 'high')
  const [exclude, setExclude] = useState([])

  useEffect(() => setTarget(initial), [initial])

  const targetType = target.measure ? 'measure' : cols.info[target.column]?.type
  const targetOptions = [
    ...measures.map((m) => ({ value: `m:${m.name}`, label: `★ ${m.name} · measure` })),
    ...cols.category.filter((c) => cols.info[c].unique <= 60).map((c) => ({ value: c, label: `${c} · category` })),
    ...cols.numeric.map((c) => ({ value: c, label: `${c} · numeric` })),
  ]
  const body = {
    target: target.measure ? { measure: target.measure } : { column: target.column, value: targetType === 'category' ? target.value : null },
    direction,
    exclude,
    filters,
  }
  const ready = target.measure || (target.column && (targetType !== 'category' || target.value))
  const { data, loading, error } = useAnalysis(dataset.id, 'drivers', body, !!ready)

  const fmtV = (v) => (data?.is_rate ? `${(v * 100).toFixed(1)}%` : data?.format ? fmtM(v, data.format) : fmt(v))
  const excessTotal = data?.findings?.reduce((a, f) => a + f.impact, 0) || 1

  if (!targetOptions.length) return <Empty>Need at least one category or numeric column to analyse.</Empty>

  return (
    <>
      <div className="controls">
        <Field label="Problem to explain">
          <Select
            value={target.measure ? `m:${target.measure}` : target.column}
            onChange={(c) => {
              if (c.startsWith('m:')) {
                const m = measures.find((x) => x.name === c.slice(2))
                setTarget({ measure: c.slice(2) })
                setDirection(m?.better === 'higher' ? 'low' : 'high')
                return
              }
              const info = cols.info[c]
              setTarget({ column: c, value: info?.type === 'category' ? badValue(info) : null })
              setExclude((x) => x.filter((e) => e !== c))
            }}
            options={targetOptions}
          />
        </Field>
        {targetType === 'category' && (
          <Field label="Problem value">
            <Select value={target.value} onChange={(v) => setTarget({ ...target, value: v })} options={(cols.info[target.column]?.values || []).map((v) => ({ value: String(v.value), label: `${v.value} (${v.count.toLocaleString()})` }))} />
          </Field>
        )}
        <Field label="What is bad?">
          <Seg value={direction} onChange={setDirection} options={[{ value: 'high', label: targetType === 'category' ? 'Higher rate' : 'Higher value' }, { value: 'low', label: targetType === 'category' ? 'Lower rate' : 'Lower value' }]} />
          {targetType === 'measure' && <span className="muted small">Columns used inside the measure are skipped automatically.</span>}
        </Field>
        <Field label="Ignore these columns (e.g. columns that are just another form of the problem)">
          <ColumnChips options={cols.all.filter((c) => c !== target.column && (cols.info[c].type === 'category' || cols.info[c].type === 'numeric'))} selected={exclude} onChange={setExclude} />
        </Field>
      </div>

      {!target.measure && filters.some((f) => f.column === target.column) && (
        <div className="err" style={{ marginBottom: 12, background: 'var(--warning-bg)', color: 'var(--serious)' }}>
          ⚠ You have a filter on “{target.column}”, the column being explained. Remove it to compare problem rows against normal rows.
        </div>
      )}
      {error && <ErrorBox error={error} />}
      {data?.error && <ErrorBox error={data.error} />}
      {loading && !data && <Loading height={300} />}

      {data && !data.error && (
        <div style={{ opacity: loading ? 0.55 : 1, transition: 'opacity .2s' }}>
          <div className="stat-row">
            <div className="stat"><div className="l">Baseline {target.measure ? `(${target.measure})` : data.is_rate ? 'rate' : 'average'}</div><div className="v">{fmtV(data.overall)}</div></div>
            <div className="stat"><div className="l">Rows analysed</div><div className="v">{data.rows.toLocaleString()}</div></div>
            <div className="stat"><div className="l">Factors tested</div><div className="v">{data.factors.length}</div></div>
            <div className="stat" style={{ gridColumn: 'span 2' }}><div className="l">Explaining</div><div className="v" style={{ fontSize: 14, paddingTop: 4 }}>{data.target_label}</div></div>
          </div>

          <div className="grid">
            <div className="span-12">
              <Card title="Likely root causes" sub="Ranked by how much of the problem each group accounts for">
                {data.insights.length ? (
                  <ul className="insights">
                    {data.insights.map((t, i) => <li key={i}><span className="num">{i + 1}</span><span>{t}</span></li>)}
                  </ul>
                ) : <Empty>No group stands out from the baseline. Try another target or fewer filters.</Empty>}
              </Card>
            </div>

            <div className="span-8">
              <Card title="Top contributing groups" sub="Share of excess = how much of the above-baseline problem this group explains">
                <div className="table-wrap" style={{ maxHeight: 460 }}>
                  <table className="t">
                    <thead>
                      <tr><th>Factor</th><th>Value</th><th className="n">Rows</th><th className="n">{target.measure ? 'Value' : data.is_rate ? 'Rate' : 'Avg'}</th><th className="n">Lift</th><th>Share of excess</th><th></th></tr>
                    </thead>
                    <tbody>
                      {data.findings.map((f, i) => (
                        <tr key={i}>
                          <td className="muted">{f.column}</td>
                          <td><b>{f.value}</b></td>
                          <td className="n">{f.count.toLocaleString()}</td>
                          <td className="n">{fmtV(f.group_value)}</td>
                          <td className="n">{f.lift ? `${f.lift.toFixed(2)}×` : '—'}</td>
                          <td><div className="bar-cell"><div className="track"><div className="fill" style={{ width: `${(f.impact / excessTotal) * 100}%`, background: pal.critical }} /></div><span className="small">{((f.impact / excessTotal) * 100).toFixed(0)}%</span></div></td>
                          <td><button className="link small" onClick={() => addFilter({ column: f.column, op: 'in', value: [f.value] })}>Drill in</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>

            <div className="span-4">
              <Card title="Factor strength" sub="How much each column explains the variation">
                <div className="table-wrap" style={{ maxHeight: 460 }}>
                  <table className="t">
                    <tbody>
                      {data.factors.map((f) => (
                        <tr key={f.column}>
                          <td style={{ maxWidth: 150 }}>
                            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={f.column}>{f.column}</div>
                            {f.possible_leak && <span className="badge warn" title="Very strong link — this column may just be another form of the problem itself">⚠ maybe same as target</span>}
                          </td>
                          <td><div className="bar-cell" style={{ minWidth: 90 }}><div className="track"><div className="fill" style={{ width: `${Math.min(100, f.strength * 100)}%` }} /></div><span className="small">{(f.strength * 100).toFixed(1)}%</span></div></td>
                          <td><button className="link small" onClick={() => setExclude([...exclude, f.column])} title="Ignore this column">Ignore</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>

            {(() => {
              const top = data.factors.filter((f) => f.kind === 'category' && !f.possible_leak).map((f) => f.column)
              return top.length >= 2 ? (
                <div className="span-12">
                  <FactorMap target={body.target} defaultX={top[0]} defaultY={top[1]} title="3D factor map" />
                </div>
              ) : null
            })()}

            {data.combos.length > 0 && (
              <div className="span-12">
                <Card title="Combinations to watch" sub="Two conditions together that are worse than either alone">
                  <div className="table-wrap">
                    <table className="t">
                      <thead><tr><th>Condition</th><th className="n">Rows</th><th className="n">{target.measure ? 'Value' : data.is_rate ? 'Rate' : 'Avg'}</th><th className="n">Lift</th><th></th></tr></thead>
                      <tbody>
                        {data.combos.map((c, i) => (
                          <tr key={i}>
                            <td>{c.columns[0]} = <b>{c.values[0]}</b> &nbsp;+&nbsp; {c.columns[1]} = <b>{c.values[1]}</b></td>
                            <td className="n">{c.count.toLocaleString()}</td>
                            <td className="n">{fmtV(c.group_value)}</td>
                            <td className="n">{c.lift ? `${c.lift.toFixed(2)}×` : '—'}</td>
                            <td><button className="link small" onClick={() => { addFilter({ column: c.columns[0], op: 'in', value: [c.values[0]] }); addFilter({ column: c.columns[1], op: 'in', value: [c.values[1]] }) }}>Drill in</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </div>
            )}

            {data.factors.filter((f) => f.kind === 'numeric' && f.bins?.length && !f.possible_leak).slice(0, 2).map((f) => (
              <div className="span-6" key={f.column}>
                <Card title={`${target.measure || (data.is_rate ? 'Rate' : 'Average')} by ${f.column} range`} sub={`Rank correlation ${f.correlation > 0 ? '+' : ''}${f.correlation.toFixed(2)}`}>
                  <SeriesChart rows={f.bins.map((b) => ({ x: b.x, value: data.is_rate ? b.value * 100 : b.value }))} keys={['value']} colors={{ value: pal.series[0] }} type="bar" height={220} valueLabel={target.measure || (data.is_rate ? 'Rate %' : 'Average')} format={data.format} />
                </Card>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
