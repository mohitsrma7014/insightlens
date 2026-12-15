import { useState } from 'react'
import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt } from '../lib/format'
import { Card, Empty, ErrorBox, Icon, Loading } from '../components/ui'
import { useCountUp } from '../lib/motion'

const SEV = {
  high: { cls: 'critical', label: 'High' },
  medium: { cls: 'warn', label: 'Medium' },
  low: { cls: 'neutral', label: 'Low' },
}

const TYPE_ICON = {
  missing: '◌',
  invalid: '✕',
  duplicates: '⧉',
  inconsistent: 'Aa',
  outliers: '↕',
  empty: '∅',
  constant: '=',
}

// Compare two steps regardless of key order
const sameStep = (a, b) => {
  if (!a || !b) return false
  const norm = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
  return norm(a) === norm(b)
}

export function useQuality() {
  const { dataset } = useApp()
  return useAnalysis(dataset.id, 'quality', { v: dataset.updated_at })
}

export function QualityBanner({ onOpen }) {
  const { dataset } = useApp()
  const { data } = useQuality()
  const [hidden, setHidden] = useState(false)
  if (!data || !data.issue_count || hidden) return null
  const types = [...new Set(data.issues.map((i) => data.labels[i.type].toLowerCase()))]
  return (
    <div className={`qbanner ${data.high ? 'high' : ''}`} role="status">
      <span className="qicon">⚠</span>
      <span>
        <b>{data.issue_count} data issue{data.issue_count > 1 ? 's' : ''} found</b>
        {data.high ? ` (${data.high} serious)` : ''} in {dataset.name}: {types.slice(0, 4).join(', ')}
        {types.length > 4 ? ' and more' : ''}. Results may be off until the data is cleaned.
      </span>
      <span className="spacer" />
      <button className="btn sm primary" onClick={onOpen}>Review & clean</button>
      <button className="btn ghost icon" onClick={() => setHidden(true)} aria-label="Hide warning"><Icon name="x" size={14} /></button>
    </div>
  )
}

function Gauge({ value, cls }) {
  const shown = useCountUp(value)
  const r = 27
  const c = 2 * Math.PI * r
  const color = cls === 'good' ? 'var(--good)' : cls === 'warn' ? 'var(--serious)' : 'var(--critical)'
  return (
    <div className="gauge" aria-label={`Quality score ${value.toFixed(1)}%`}>
      <svg width="64" height="64" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="6" />
        <circle className="arc" cx="32" cy="32" r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} style={{ filter: `drop-shadow(0 0 6px ${color})` }} />
      </svg>
      <div className="gv">{shown.toFixed(0)}%</div>
    </div>
  )
}

export default function DataQuality() {
  const { dataset, setCleaning, busy } = useApp()
  const { data, loading, error } = useQuality()
  const [typeFilter, setTypeFilter] = useState('all')
  const steps = dataset.cleaning || []

  const apply = (newSteps, msg) => setCleaning([...steps, ...newSteps], msg)
  const removeStep = (idx) => setCleaning(steps.filter((_, i) => i !== idx), 'Step removed')

  if (error) return <ErrorBox error={error} />
  if (!data) return <Loading height={400} />

  const scoreCls = data.score >= 98 && !data.high ? 'good' : data.score >= 90 ? 'warn' : 'critical'
  const issues = typeFilter === 'all' ? data.issues : data.issues.filter((i) => i.type === typeFilter)

  return (
    <div style={{ opacity: loading || busy ? 0.6 : 1, transition: 'opacity .2s', pointerEvents: busy ? 'none' : undefined }}>
      <div className="stat-row">
        <div className="stat gauge-stat">
          <Gauge value={data.score} cls={scoreCls} />
          <div>
            <div className="l">Data quality score</div>
            <div className="v"><span className={`badge ${scoreCls}`}>{scoreCls === 'good' ? 'Good' : scoreCls === 'warn' ? 'Needs attention' : 'Poor'}</span></div>
          </div>
        </div>
        <div className="stat">
          <div className="l">Issues found</div>
          <div className="v">{data.issue_count} {data.high > 0 && <span className="badge critical">{data.high} serious</span>}</div>
        </div>
        <div className="stat">
          <div className="l">Rows now</div>
          <div className="v">{data.rows.toLocaleString()} <span className="muted small">of {data.raw_rows.toLocaleString()} in file</span></div>
        </div>
        <div className="stat">
          <div className="l">Columns now</div>
          <div className="v">{data.columns} <span className="muted small">of {data.raw_columns}</span></div>
        </div>
        <div className="stat">
          <div className="l">Cleaning steps applied</div>
          <div className="v">{steps.length}</div>
        </div>
      </div>

      <div className="qactions">
        <button className="btn primary" disabled={!data.fix_all.length} onClick={() => apply(data.fix_all, `Applied ${data.fix_all.length} recommended fixes`)}>
          ✓ Fix all recommended {data.fix_all.length ? `(${data.fix_all.length})` : ''}
        </button>
        <button className="btn" disabled={!steps.length} onClick={() => setCleaning(steps.slice(0, -1), 'Last step undone')}>↶ Undo last step</button>
        <button className="btn danger" disabled={!steps.length} onClick={() => setCleaning([], 'Back to the original data')}>Reset to original</button>
        <span className="muted small">Your uploaded file is never changed. Cleaning is applied on top of it and can be undone anytime. Outliers are never fixed automatically because they can be real problems.</span>
      </div>

      {!data.issues.length ? (
        <Card>
          <Empty>
            <div style={{ fontSize: 28, color: 'var(--good)' }}>✓</div>
            <b style={{ color: 'var(--ink)' }}>No data issues found.</b>
            <div>All analyses are using clean data.</div>
          </Empty>
        </Card>
      ) : (
        <>
          <div className="section-title">Fix by issue type</div>
          <div className="qtypes">
            {data.bulk.map((b) => (
              <div className="card qtype" key={b.type}>
                <div className="qtype-head">
                  <span className="qtype-icon">{TYPE_ICON[b.type]}</span>
                  <div>
                    <div className="card-title">{b.label}</div>
                    <div className="card-sub">{b.issues} issue{b.issues > 1 ? 's' : ''} · {fmt(b.cells)} {b.type === 'duplicates' ? 'rows' : b.type === 'empty' || b.type === 'constant' ? 'rows affected' : 'cells'}</div>
                  </div>
                </div>
                <div className="qtype-actions">
                  {b.actions.map((a) => (
                    <button key={a.label} className="btn sm" title={a.hint || ''} onClick={() => apply(a.steps, a.label)}>{a.label}</button>
                  ))}
                  <button className="btn sm ghost" onClick={() => apply(b.ignore, `${b.label}: ignored`)}>Ignore</button>
                </div>
              </div>
            ))}
          </div>

          <div className="section-title">
            All issues
            <span className="spacer" />
            <div className="seg">
              <button className={typeFilter === 'all' ? 'on' : ''} onClick={() => setTypeFilter('all')}>All ({data.issues.length})</button>
              {data.bulk.map((b) => (
                <button key={b.type} className={typeFilter === b.type ? 'on' : ''} onClick={() => setTypeFilter(b.type)}>{b.label.split(' (')[0]} ({b.issues})</button>
              ))}
            </div>
          </div>
          <Card bodyStyle={{ paddingTop: 14 }}>
            <div className="table-wrap">
              <table className="t qtable">
                <thead>
                  <tr><th>Severity</th><th>Issue</th><th>Column</th><th className="n">Affected</th><th>Details</th><th>Fix</th></tr>
                </thead>
                <tbody>
                  {issues.map((i) => (
                    <tr key={i.id}>
                      <td><span className={`badge ${SEV[i.severity].cls}`}>{SEV[i.severity].label}</span></td>
                      <td><b>{data.labels[i.type]}</b></td>
                      <td>{i.column || <span className="muted">all columns</span>}</td>
                      <td className="n">{fmt(i.count)}<div className="muted small">{i.pct < 0.1 ? '<0.1' : i.pct.toFixed(1)}%</div></td>
                      <td className="wrap">
                        {i.message}
                        {i.type === 'inconsistent' && i.examples && (
                          <div className="small muted" style={{ marginTop: 4 }}>
                            {i.examples.map((e) => <div key={e.value}>{e.value} → <b style={{ color: 'var(--ink)' }}>{e.use}</b></div>)}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="qfix">
                          {i.actions.map((a) => (
                            <button key={a.label} className={`btn sm ${sameStep(a.step, i.recommended) ? 'primary' : ''}`} onClick={() => apply([a.step], `${a.label} · ${i.column || 'all rows'}`)}>{a.label}</button>
                          ))}
                          <button className="btn sm ghost" onClick={() => apply([{ op: 'ignore', issue: i.id }], 'Issue ignored')}>Ignore</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="muted small" style={{ marginTop: 8 }}>Highlighted button = recommended fix (what “Fix all” applies).</div>
          </Card>
        </>
      )}

      {data.steps.length > 0 && (
        <>
          <div className="section-title">Cleaning history</div>
          <Card bodyStyle={{ paddingTop: 14 }}>
            <ol className="steps-log">
              {data.steps.map((s) => (
                <li key={s.index}>
                  <span>{s.label}</span>
                  <button className="link small" onClick={() => removeStep(s.index)}>Undo this</button>
                </li>
              ))}
            </ol>
          </Card>
        </>
      )}
    </div>
  )
}
