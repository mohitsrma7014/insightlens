import { useEffect, useState } from 'react'
import { api, errMsg } from './api'

/** Runs an analysis call whenever its inputs change; ignores stale responses. */
export function useAnalysis(datasetId, kind, body, enabled = true) {
  const key = JSON.stringify(body)
  const [state, setState] = useState({ data: null, loading: false, error: null })

  useEffect(() => {
    if (!datasetId || !enabled) return
    let alive = true
    setState((s) => ({ ...s, loading: true, error: null }))
    api
      .analyze(datasetId, kind, JSON.parse(key))
      .then((data) => alive && setState({ data, loading: false, error: null }))
      .catch((e) => alive && setState({ data: null, loading: false, error: errMsg(e) }))
    return () => {
      alive = false
    }
  }, [datasetId, kind, key, enabled])

  return state
}
