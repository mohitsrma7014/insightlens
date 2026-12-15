import { createContext, useContext } from 'react'

export const AppCtx = createContext(null)
export const useApp = () => useContext(AppCtx)

/** Column helpers from a dataset profile. */
export function columnsByType(profile) {
  const cols = profile?.columns || []
  const of = (t) => cols.filter((c) => c.type === t).map((c) => c.name)
  return {
    all: cols.map((c) => c.name),
    numeric: of('numeric'),
    category: of('category'),
    datetime: of('datetime'),
    text: of('text'),
    info: Object.fromEntries(cols.map((c) => [c.name, c])),
  }
}

/** Enabled measures of a dataset, with a flag telling if they can be summed across groups. */
export function measuresOf(dataset) {
  return (dataset?.measures || []).filter((m) => m.enabled !== false)
}
