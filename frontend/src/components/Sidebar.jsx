import { useRef, useState } from 'react'
import { Icon } from './ui'

export function UploadZone({ onFile, uploading, progress, large = false }) {
  const input = useRef(null)
  const [drag, setDrag] = useState(false)
  const pick = (files) => files?.[0] && onFile(files[0])
  return (
    <div
      className={`dropzone ${drag ? 'drag' : ''}`}
      style={large ? { padding: 34, background: 'var(--surface)' } : undefined}
      onClick={() => !uploading && input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        pick(e.dataTransfer.files)
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && input.current?.click()}
    >
      <input ref={input} type="file" accept=".xlsx,.xls,.xlsm,.csv" hidden onChange={(e) => { pick(e.target.files); e.target.value = '' }} />
      <div className="up-ico" style={large ? { width: 46, height: 46 } : undefined}>
        <Icon name="upload" size={large ? 24 : 18} />
      </div>
      <div className="big">{uploading ? (progress < 1 ? `Uploading… ${Math.round(progress * 100)}%` : 'Analysing columns…') : 'Upload Excel / CSV'}</div>
      <div className="hint">Drag & drop or click · .xlsx .xls .csv</div>
      {uploading && (
        <div className="progress">
          <div style={{ width: `${Math.max(5, progress * 100)}%` }} />
        </div>
      )}
    </div>
  )
}

export default function Sidebar({ datasets, activeId, onSelect, onUpload, onDelete, uploading, progress }) {
  const [confirm, setConfirm] = useState(null)
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">◆</div>
        <div>
          InsightLens
          <small>Root-cause analytics</small>
        </div>
      </div>
      <div className="side-section">
        <UploadZone onFile={onUpload} uploading={uploading} progress={progress} />
      </div>
      <div className="side-label" style={{ padding: '14px 18px 6px' }}>
        Datasets ({datasets.length})
      </div>
      <div className="ds-list">
        {datasets.length === 0 && <div className="muted small" style={{ padding: '4px 10px' }}>No files yet.</div>}
        {datasets.map((d) => (
          <div key={d.id} className={`ds-item ${d.id === activeId ? 'active' : ''}`} onClick={() => onSelect(d.id)}>
            <Icon name="file" />
            <div className="meta">
              <div className="name" title={d.name}>
                {d.name}
              </div>
              <div className="sub">
                {d.rows.toLocaleString()} rows · {d.columns} cols{d.sheets?.length > 1 ? ` · ${d.sheet}` : ''}
              </div>
            </div>
            <button
              className={`btn ghost sm del ${confirm === d.id ? 'confirm danger' : ''}`}
              title="Delete dataset"
              onClick={(e) => {
                e.stopPropagation()
                if (confirm === d.id) {
                  onDelete(d.id)
                  setConfirm(null)
                } else {
                  setConfirm(d.id)
                  setTimeout(() => setConfirm((c) => (c === d.id ? null : c)), 3000)
                }
              }}
            >
              {confirm === d.id ? 'Delete?' : <Icon name="trash" size={14} />}
            </button>
          </div>
        ))}
      </div>
    </aside>
  )
}
