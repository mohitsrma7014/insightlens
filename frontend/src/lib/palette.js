// Validated categorical palette (fixed order, never cycled) + chart chrome per theme.
const PALETTES = {
  light: {
    series: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
    other: '#a3a3a3',
    soft: '#9dc8f7',
    surface: '#ffffff',
    ink: '#191919',
    ink2: '#666666',
    grid: '#e7e7e7',
    axis: '#c2c2c2',
    critical: '#dc3c3d',
    serious: '#f18a59',
  },
  dark: {
    series: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
    other: '#6b6b6b',
    soft: '#1b64be',
    surface: '#141924',
    ink: '#eef1f6',
    ink2: '#9aa3b2',
    grid: '#252b38',
    axis: '#3a4152',
    critical: '#eb6263',
    serious: '#f18a59',
  },
}

export const getPalette = (theme) => PALETTES[theme] || PALETTES.light

/**
 * Colour follows the entity, never its rank: a value always gets the same
 * slot, based on its position in the column's full (alphabetical) value list.
 */
export function colorForValue(pal, value, allValues) {
  if (value === 'Other') return pal.other
  if (!allValues || !allValues.length) return pal.series[0]
  const sorted = [...allValues].map(String).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const idx = sorted.indexOf(String(value))
  return idx < 0 ? pal.other : pal.series[idx % pal.series.length]
}

/** Colours for a list of series keys belonging to a split column. */
export function seriesColors(pal, keys, column, profile) {
  const values = profile?.columns?.find((c) => c.name === column)?.values?.map((v) => v.value) || keys
  // If a column has more than 8 values we fall back to slot-by-key-position (keys are capped at 6 + Other)
  const useAll = values.length <= pal.series.length
  return Object.fromEntries(
    keys.map((k, i) => [
      k,
      k === 'Other' ? pal.other : useAll ? colorForValue(pal, k, values) : pal.series[i % pal.series.length],
    ]),
  )
}
