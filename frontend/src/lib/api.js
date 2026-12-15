import axios from 'axios'

// Change this in a .env file (VITE_API_URL=...) if the backend runs elsewhere.
export const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000/api'

const http = axios.create({ baseURL: API_URL, timeout: 120000 })

export const api = {
  list: () => http.get('/datasets/').then((r) => r.data),
  get: (id) => http.get(`/datasets/${id}/`).then((r) => r.data),
  upload: (file, onProgress) => {
    const fd = new FormData()
    fd.append('file', file)
    return http
      .post('/datasets/', fd, {
        onUploadProgress: (e) => onProgress?.(e.total ? e.loaded / e.total : 0),
      })
      .then((r) => r.data)
  },
  update: (id, body) => http.patch(`/datasets/${id}/`, body).then((r) => r.data),
  remove: (id) => http.delete(`/datasets/${id}/`),
  analyze: (id, kind, body) => http.post(`/datasets/${id}/${kind}/`, body).then((r) => r.data),
  report: async (id, fmt, body) => {
    const r = await http.post(`/datasets/${id}/report/${fmt}/`, body, { responseType: 'blob', timeout: 300000 })
    const cd = r.headers['content-disposition'] || ''
    const m = cd.match(/filename="([^"]+)"/)
    return { blob: r.data, filename: m ? m[1] : `report.${fmt}` }
  },
  exportCsv: (id, filters) =>
    http.post(`/datasets/${id}/export/`, { filters }, { responseType: 'blob' }).then((r) => r.data),
}

export async function blobError(e) {
  // errors from blob requests arrive as a Blob — read the JSON message out of it
  try {
    const txt = await e?.response?.data?.text?.()
    if (txt) return JSON.parse(txt).error || txt
  } catch {
    /* not JSON */
  }
  return errMsg(e)
}

export function errMsg(e) {
  if (e?.code === 'ERR_NETWORK') return 'Cannot reach the backend. Is the Django server running on port 8000?'
  return e?.response?.data?.error || e?.message || 'Something went wrong'
}
