const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const full = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function fmt(v, opts = {}) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  if (typeof v !== 'number') return String(v)
  if (opts.pct) return `${v.toFixed(opts.digits ?? 1)}%`
  if (opts.compact !== false && Math.abs(v) >= 10000) return compact.format(v)
  return full.format(v)
}

export const fmtCompact = (v) => (typeof v === 'number' ? compact.format(v) : v)

export function fmtCell(v) {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return full.format(v)
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T00:00:00/.test(v)) return v.slice(0, 10)
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 16).replace('T', ' ')
  return String(v)
}

export const fmtDate = (v) => (v ? String(v).slice(0, 10) : '—')

export const AGG_LABELS = {
  count: 'Count of rows',
  sum: 'Sum',
  mean: 'Average',
  median: 'Median',
  min: 'Minimum',
  max: 'Maximum',
  nunique: 'Distinct count',
}

export function metricLabel(m) {
  if (m?.measure) return m.measure
  if (!m || m.agg === 'count' || !m.column) return 'Row count'
  const n = { sum: 'Total', mean: 'Average', median: 'Median', min: 'Min', max: 'Max', nunique: 'Distinct' }
  return `${n[m.agg] || m.agg} of ${m.column}`
}

/** Start/end dates (YYYY-MM-DD) for a period label returned by the backend. */
export function periodRange(x, freq) {
  const pad = (n) => String(n).padStart(2, '0')
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (freq === 'D') return [x, x]
  if (freq === 'W') {
    const d = new Date(`${x}T00:00:00`)
    d.setDate(d.getDate() + 6)
    return [x, iso(d)]
  }
  if (freq === 'M') {
    const [y, m] = x.split('-').map(Number)
    return [`${y}-${pad(m)}-01`, iso(new Date(y, m, 0))]
  }
  if (freq === 'Q') {
    const [y, q] = x.split('Q').map(Number)
    return [`${y}-${pad((q - 1) * 3 + 1)}-01`, iso(new Date(y, q * 3, 0))]
  }
  if (freq === 'Y') return [`${x}-01-01`, `${x}-12-31`]
  return [x, x]
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Format a value of a measure. Percent measures already include the ×100. */
export function fmtM(v, format) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  if (typeof v !== 'number') return String(v)
  if (format === 'percent') return `${Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(1)}%`
  if (format === 'currency') return `₹${Math.abs(v) >= 10000 ? compact.format(v) : full.format(v)}`
  return fmt(v)
}

export function fmtAxis(v, format) {
  if (typeof v !== 'number') return v
  if (format === 'percent') return `${Math.abs(v) < 10 ? +v.toFixed(1) : Math.round(v)}%`
  if (format === 'currency') return `₹${compact.format(v)}`
  return compact.format(v)
}

/** A plain SUM()/COUNT()/COUNTIF() measure can be added up across groups (stacked bars, Pareto). */
export function isAdditiveFormula(formula) {
  const f = String(formula || '').trim().replace(/^=/, '')
  return /^(SUM|COUNT|COUNTIF)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)$/i.test(f)
}
