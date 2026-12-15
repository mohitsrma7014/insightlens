import { useEffect, useState } from 'react'
import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt, fmtCell, fmtDate } from '../lib/format'
import { Card, ErrorBox, Loading } from '../components/ui'

export default function DataView() {
  const { dataset, filters, profile, setColumnType } = useApp()
  const [page, setPage] = useState(1)
  const [sort, setSort] = useState(null)
  const [desc, setDesc] = useState(false)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')

  useEffect(() => {
    const t = setTimeout(() => { setQ(search); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setPage(1), [filters])

  const { data, loading, error } = useAnalysis(dataset.id, 'rows', { page, page_size: 50, sort, desc, search: q, filters })
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1

  return (
    <div className="grid">
      <div className="span-12">
        <Card title="Columns" sub="Types are detected automatically. Change a type if it was guessed wrong — all analyses update.">
          <div className="table-wrap" style={{ maxHeight: 320 }}>
            <table className="t">
              <thead><tr><th>Column</th><th>Type</th><th className="n">Missing</th><th className="n">Distinct</th><th>Summary</th></tr></thead>
              <tbody>
                {profile.columns.map((c) => (
                  <tr key={c.name}>
                    <td><b>{c.name}</b></td>
                    <td>
                      {dataset.base_types && !(c.name in dataset.base_types) ? (
                        <span className="badge neutral" title="Defined in Metrics & rules">▦ calculated · {c.type}</span>
                      ) : (
                      <select className="select" style={{ height: 28 }} value={c.type} onChange={(e) => setColumnType(c.name, e.target.value)}>
                        <option value="category">category</option>
                        <option value="numeric">numeric</option>
                        <option value="datetime">datetime</option>
                        <option value="text">text (ignored)</option>
                      </select>
                      )}
                    </td>
                    <td className="n">
                      {c.missing_pct > 0 ? <span className={`badge ${c.missing_pct > 20 ? 'warn' : 'neutral'}`}>{c.missing_pct.toFixed(1)}%</span> : <span className="muted">0</span>}
                    </td>
                    <td className="n">{c.unique.toLocaleString()}</td>
                    <td className="muted small">
                      {c.type === 'numeric' && `min ${fmt(c.min)} · avg ${fmt(c.mean)} · max ${fmt(c.max)}`}
                      {c.type === 'datetime' && `${fmtDate(c.min)} → ${fmtDate(c.max)}`}
                      {c.type === 'category' && c.values?.slice(0, 4).map((v) => `${v.value} (${v.count})`).join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
      <div className="span-12">
        <Card
          title="Rows"
          sub={data ? `${data.total.toLocaleString()} matching rows` : null}
          actions={<input className="input" placeholder="Search all columns…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 240 }} />}
        >
          {error && <ErrorBox error={error} />}
          {loading && !data && <Loading height={300} />}
          {data && (
            <>
              <div className="table-wrap" style={{ maxHeight: 560, opacity: loading ? 0.6 : 1 }}>
                <table className="t">
                  <thead>
                    <tr>
                      {data.columns.map((c) => (
                        <th key={c} className="sortable" onClick={() => { if (sort === c) setDesc(!desc); else { setSort(c); setDesc(false) } }}>
                          {c} {sort === c ? (desc ? '↓' : '↑') : ''}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r, i) => (
                      <tr key={i}>
                        {data.columns.map((c) => {
                          const v = fmtCell(r[c])
                          return <td key={c} className={typeof r[c] === 'number' ? 'n' : ''} title={v ?? ''}>{v === null ? <span className="null">empty</span> : v}</td>
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pager">
                Page {page} of {pages.toLocaleString()}
                <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <button className="btn sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
