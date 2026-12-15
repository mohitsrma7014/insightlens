import { useContext, useEffect, useState } from 'react'
import { api, errMsg } from './api'
import { AppCtx } from './context'

// Shared client cache: identical requests (same dataset version + body) are sent once,
// and re-opening a tab shows the previous result instantly.
const cache = new Map()
const inflight = new Map()
const MAX = 250

function remember(key, data) {
  cache.set(key, data)
  if (cache.size > MAX) cache.delete(cache.keys().next().value)
}

export function fetchAnalysis(datasetId, kind, body, version) {
  const key = JSON.stringify([datasetId, version, kind, body])
  if (cache.has(key)) return Promise.resolve(cache.get(key))
  if (inflight.has(key)) return inflight.get(key)
  const p = api
    .analyze(datasetId, kind, body)
    .then((d) => {
      remember(key, d)
      return d
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** Runs an analysis whenever its inputs (or the dataset's data version) change; ignores stale responses. */
export function useAnalysis(datasetId, kind, body, enabled = true) {
  const ctx = useContext(AppCtx)
  const version = ctx?.dataset?.data_version ?? 0
  const bodyKey = JSON.stringify(body)
  const key = JSON.stringify([datasetId, version, kind, body])
  const [state, setState] = useState(() => ({ data: cache.get(key) ?? null, loading: false, error: null }))

  useEffect(() => {
    if (!datasetId || !enabled) return
    let alive = true
    const hit = cache.get(key)
    if (hit) {
      setState({ data: hit, loading: false, error: null })
      return
    }
    setState((s) => ({ ...s, loading: true, error: null }))
    fetchAnalysis(datasetId, kind, JSON.parse(bodyKey), version)
      .then((data) => alive && setState({ data, loading: false, error: null }))
      .catch((e) => alive && setState({ data: null, loading: false, error: errMsg(e) }))
    return () => {
      alive = false
    }
  }, [datasetId, kind, bodyKey, key, version, enabled])

  return state
}
