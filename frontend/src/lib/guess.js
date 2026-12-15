// Heuristics to pre-select sensible "problem" columns. The user can always change them.
const STATUS_COL = /status|result|outcome|verdict|judg|disposition|pass|fail|\bok\b|\bng\b|accept|quality/i
const DEFECT_COL = /defect|reject|reason|cause|fault|error|issue/i
export const BAD_VAL = /reject|fail|\bng\b|defect|not ?ok|\bbad\b|scrap|\bnok\b|rework|hold|error|late|delay|breach|escalat/i
const BAD_NUM = /reject|defect|scrap|fail|downtime|delay|loss|error|complaint|cost|return|ppm|rework|breakdown/i

export function badValue(info) {
  const vals = info?.values || []
  const bad = vals.find((v) => BAD_VAL.test(String(v.value)))
  // Otherwise the rarest value is usually the "problem" outcome
  return String((bad || vals[vals.length - 1])?.value ?? '')
}

export function guessTarget(cols) {
  let best = null
  for (const c of cols.category) {
    const info = cols.info[c]
    if (info.unique < 2 || info.unique > 12) continue
    let score = 0
    if (STATUS_COL.test(c)) score += 3
    if (DEFECT_COL.test(c)) score += 1
    if ((info.values || []).some((v) => BAD_VAL.test(String(v.value)))) score += 3
    if (info.unique <= 4) score += 1
    if (score >= 4 && (!best || score > best.score)) best = { score, column: c }
  }
  if (best) return { column: best.column, value: badValue(cols.info[best.column]) }
  const n = cols.numeric.find((c) => BAD_NUM.test(c)) || cols.numeric[0]
  if (n) return { column: n, value: null }
  const c = cols.category.find((x) => cols.info[x].unique <= 12)
  return c ? { column: c, value: badValue(cols.info[c]) } : { column: null, value: null }
}

/** A sensible default measure: a "problem" quantity if one exists, else row count. */
export function guessMetric(cols) {
  const n = cols.numeric.find((c) => BAD_NUM.test(c))
  return n ? { column: n, agg: 'sum' } : { agg: 'count' }
}
