import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import HeroScene from './components/HeroScene'
import { api, errMsg } from './lib/api'
import { AppCtx, columnsByType, useApp } from './lib/context'
import { getPalette } from './lib/palette'
import { useAnalysis } from './lib/useAnalysis'
import { downloadBlob } from './lib/format'
import Sidebar, { UploadZone } from './components/Sidebar'
import FilterBar from './components/FilterBar'
import { ErrorBox, Icon, Loading } from './components/ui'
import Overview from './views/Overview'
import Trends from './views/Trends'
import Pareto from './views/Pareto'
import RootCause from './views/RootCause'
import Anomalies from './views/Anomalies'
import DataView from './views/DataView'
import DataQuality, { QualityBanner, useQuality } from './views/DataQuality'
import Metrics from './views/Metrics'
import Tables from './views/Tables'
import Reports, { defaultReport, useReportDownload } from './views/Reports'

const TABS = [
  { id: 'overview', label: 'Overview', View: Overview },
  { id: 'quality', label: 'Data quality', View: DataQuality },
  { id: 'metrics', label: 'Metrics & rules', View: Metrics },
  { id: 'rootcause', label: 'Root cause', View: RootCause },
  { id: 'pareto', label: 'Pareto 80/20', View: Pareto },
  { id: 'trends', label: 'Trends', View: Trends },
  { id: 'anomalies', label: 'Anomalies', View: Anomalies },
  { id: 'tables', label: 'Tables', View: Tables },
  { id: 'reports', label: 'Reports', View: Reports },
  { id: 'data', label: 'Data & columns', View: DataView },
]

const store = {
  get: (k, d) => {
    try {
      return localStorage.getItem(k) ?? d
    } catch {
      return d
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      /* storage unavailable */
    }
  },
}

export default function App() {
  const [theme, setTheme] = useState(() => store.get('il-theme', 'dark'))
  const [datasets, setDatasets] = useState([])
  const [activeId, setActiveId] = useState(null)
  const [dataset, setDataset] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [filters, setFilters] = useState([])
  const [tab, setTab] = useState('overview')
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [toast, setToast] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    store.set('il-theme', theme)
  }, [theme])

  const notify = (msg) => {
    setToast(msg)
    setTimeout(() => setToast(null), 3500)
  }

  const refreshList = useCallback(() => api.list().then(setDatasets).catch((e) => setLoadError(errMsg(e))), [])

  useEffect(() => {
    api
      .list()
      .then((list) => {
        setDatasets(list)
        const last = Number(store.get('il-last', 0))
        const pick = list.find((d) => d.id === last) || list[0]
        if (pick) setActiveId(pick.id)
      })
      .catch((e) => setLoadError(errMsg(e)))
  }, [])

  useEffect(() => {
    if (!activeId) {
      setDataset(null)
      return
    }
    store.set('il-last', String(activeId))
    setDataset(null)
    setFilters([])
    setLoadError(null)
    api.get(activeId).then(setDataset).catch((e) => setLoadError(errMsg(e)))
  }, [activeId])

  const upload = async (file) => {
    setUploading(true)
    setProgress(0)
    try {
      const ds = await api.upload(file, setProgress)
      await refreshList()
      setActiveId(ds.id)
      setTab('overview')
      const q = ds.quality
      const sg = ds.suggestions
      notify(
        `Loaded ${ds.rows.toLocaleString()} rows in ${ds.load_seconds ?? '–'}s` +
          (q?.issue_count ? ` · ⚠ ${q.issue_count} data issue${q.issue_count > 1 ? 's' : ''}` : ' · no data issues') +
          (sg?.domain ? ` · ${sg.domain} data detected` : ''),
      )
    } catch (e) {
      notify(errMsg(e))
    } finally {
      setUploading(false)
    }
  }

  const remove = async (id) => {
    await api.remove(id).catch((e) => notify(errMsg(e)))
    const list = await api.list()
    setDatasets(list)
    if (id === activeId) setActiveId(list[0]?.id || null)
  }

  const update = useCallback(
    async (body, { resetFilters = false } = {}) => {
      try {
        const ds = await api.update(dataset.id, body)
        setDataset(ds)
        if (resetFilters) setFilters([])
        refreshList()
        return ds
      } catch (e) {
        notify(errMsg(e))
      }
    },
    [dataset, refreshList],
  )

  const ctx = useMemo(() => {
    if (!dataset) return null
    const cols = columnsByType(dataset.profile)
    return {
      dataset,
      profile: dataset.profile,
      cols,
      filters,
      setFilters,
      addFilter: (f) => setFilters((prev) => [...prev.filter((x) => x.column !== f.column), f]),
      pal: getPalette(theme),
      theme,
      saveLayout: (layout) => {
        setDataset((d) => ({ ...d, layout }))
        api.update(dataset.id, { layout }).catch((e) => notify(errMsg(e)))
      },
      notify,
      // tables / reports / saved views don't change data: save optimistically, no reload
      saveTables: (tables, msg) => savePresentation('tables', tables, msg),
      saveReports: (reports, msg) => savePresentation('reports', reports, msg),
      saveViews: (saved_views, msg) => savePresentation('saved_views', saved_views, msg),
      busy,
      goTab: setTab,
      saveLogic: async (body, msg) => {
        setBusy(true)
        const ds = await update(body)
        setBusy(false)
        if (ds) {
          const errs = (ds.logic_errors || []).length
          notify(errs ? `⚠ ${errs} formula problem${errs > 1 ? 's' : ''} — see Metrics & rules` : `${msg || 'Saved'} · ${ds.rows.toLocaleString()} rows`)
        }
      },
      setCleaning: async (cleaning, msg) => {
        setBusy(true)
        const ds = await update({ cleaning })
        setBusy(false)
        if (ds) notify(`${msg || 'Cleaning updated'} · ${ds.rows.toLocaleString()} rows, ${ds.columns} columns`)
      },
      setColumnType: (col, type) => {
        setFilters((prev) => prev.filter((f) => f.column !== col))
        update({ column_types: { [col]: type } })
      },
    }
  }, [dataset, filters, theme, update, busy])

  function savePresentation(field, value, msg) {
    setDataset((d) => ({ ...d, [field]: value }))
    api
      .update(dataset.id, { [field]: value })
      .then(() => msg && notify(msg))
      .catch((e) => notify(errMsg(e)))
  }

  const exportCsv = async () => {
    try {
      const blob = await api.exportCsv(dataset.id, filters)
      downloadBlob(blob, `${dataset.name.replace(/\.[^.]+$/, '')}_filtered.csv`)
    } catch (e) {
      notify(errMsg(e))
    }
  }

  const View = TABS.find((t) => t.id === tab)?.View || Overview

  return (
    <div className="app">
      <Sidebar datasets={datasets} activeId={activeId} onSelect={setActiveId} onUpload={upload} onDelete={remove} uploading={uploading} progress={progress} />
      <main className="main">
        {!dataset ? (
          <div className="scroll">
            {loadError && <div className="content"><ErrorBox error={loadError} /></div>}
            {activeId && !loadError ? (
              <div className="content"><Loading height={400} /></div>
            ) : (
              !loadError && (
                <div className="hero-wrap">
                  <HeroScene theme={theme} />
                  <div className="empty hero">
                    <h2>Find out <span>what’s driving</span> your numbers</h2>
                    <p>Upload any Excel or CSV file. InsightLens checks the data quality, builds a dashboard, and finds the likely root causes for you.</p>
                    <div style={{ marginTop: 22 }}><UploadZone onFile={upload} uploading={uploading} progress={progress} large /></div>
                    <div className="steps">
                      <div><b>1. Upload</b>Any sheet layout. Title rows above the header are handled.</div>
                      <div><b>2. Clean</b>Missing, invalid and duplicate data is flagged with one-click fixes.</div>
                      <div><b>3. Find causes</b>Smart insights, a 3D hot-spot map, Pareto and anomaly detection.</div>
                    </div>
                  </div>
                </div>
              )
            )}
          </div>
        ) : (
          <AppCtx.Provider value={ctx}>
            <Header dataset={dataset} onSheet={(sheet) => update({ sheet, layout: [] }, { resetFilters: true })} onExport={exportCsv} theme={theme} setTheme={setTheme} onReports={() => setTab('reports')} />
            <Tabs tab={tab} setTab={setTab} />
            {tab !== 'quality' && <QualityBanner key={`${dataset.id}-${dataset.data_version}`} onOpen={() => setTab('quality')} />}
            {tab === 'overview' && <LogicBanner onOpen={() => setTab('metrics')} />}
            {!['quality', 'metrics'].includes(tab) && <FilterRow />}
            <div className="scroll">
              <div className="content">
                <View key={`${dataset.id}-${dataset.sheet}-${dataset.data_version}-${tab}`} />
              </div>
            </div>
          </AppCtx.Provider>
        )}
      </main>
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function Tabs({ tab, setTab }) {
  const { data: q } = useQuality()
  const nav = useRef(null)
  const [ink, setInk] = useState({ left: 0, width: 0 })
  useLayoutEffect(() => {
    const el = nav.current?.querySelector('.tab.active')
    if (el) setInk({ left: el.offsetLeft + 8, width: el.offsetWidth - 16 })
  }, [tab, q])
  return (
    <nav className="tabs" role="tablist" ref={nav}>
      {TABS.map((t) => (
        <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
          {t.label}
          {t.id === 'quality' && q && (
            <span className={`tbadge ${q.issue_count === 0 ? 'ok' : q.high ? 'high' : ''}`}>{q.issue_count === 0 ? '✓' : q.issue_count}</span>
          )}
        </button>
      ))}
      <span className="tab-ink" style={{ left: ink.left, width: ink.width }} />
    </nav>
  )
}

function LogicBanner({ onOpen }) {
  const { dataset } = useApp()
  const [hidden, setHidden] = useState(false)
  const { data } = useAnalysis(dataset.id, 'suggest', {}, !(dataset.measures || []).length)
  if (hidden || (dataset.measures || []).length || !data?.items?.length) return null
  const names = data.items.filter((i) => i.kind === 'measure').slice(0, 3).map((i) => i.name)
  return (
    <div className="lbanner">
      <span>✦</span>
      <span>
        <b>{data.domain ? `${data.domain} data detected.` : 'Ready-made measures available.'}</b> Add {data.items.length} suggested measures &amp; rules
        {names.length ? ` like ${names.join(', ')}` : ''} so the dashboard uses your business logic.
      </span>
      <span className="spacer" />
      <button className="btn sm primary" onClick={onOpen}>Set up metrics</button>
      <button className="btn ghost icon" onClick={() => setHidden(true)} aria-label="Hide"><Icon name="x" size={14} /></button>
    </div>
  )
}

function FilterRow() {
  const { dataset, filters } = useApp()
  const { data } = useAnalysis(dataset.id, 'kpis', { items: [{ agg: 'count' }], filters }, filters.length > 0)
  return <FilterBar filteredRows={filters.length ? data?.filtered_rows : dataset.rows} />
}

function QuickReport({ onReports }) {
  const { dataset, cols } = useApp()
  const [open, setOpen] = useState(false)
  const { busy, run } = useReportDownload()
  const ref = useRef(null)
  useEffect(() => {
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])
  const go = (fmt) => {
    setOpen(false)
    run(dataset.reports?.[0] || defaultReport(dataset, cols), fmt)
  }
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="btn primary" onClick={() => setOpen(!open)} disabled={!!busy}>
        <Icon name="file" size={15} /> {busy ? 'Building…' : 'Report'}
      </button>
      {open && (
        <div className="menu">
          <button onClick={() => go('pdf')}><b>Download PDF</b><span>{dataset.reports?.[0] ? `“${dataset.reports[0].title}”` : 'Full report of this dashboard'}</span></button>
          <button onClick={() => go('xlsx')}><b>Download Excel</b><span>Charts, tables and KPIs as sheets</span></button>
          <button onClick={() => { setOpen(false); onReports() }}><b>Customise report…</b><span>Choose sections, title, filters</span></button>
        </div>
      )}
    </div>
  )
}

function Header({ dataset, onSheet, onExport, theme, setTheme, onReports }) {
  return (
    <header className="topbar">
      <div style={{ minWidth: 0 }}>
        <h1 title={dataset.name}>{dataset.name}</h1>
        <div className="sub">
          {dataset.rows.toLocaleString()} rows · {dataset.columns} columns
          {dataset.cleaning_steps > 0 && <> · <span title="Cleaning steps applied (see Data quality)">cleaned ({dataset.cleaning_steps} step{dataset.cleaning_steps > 1 ? 's' : ''}, {dataset.raw_rows.toLocaleString()} rows in file)</span></>}
        </div>
      </div>
      {dataset.sheets?.length > 1 && (
        <select className="select" value={dataset.sheet} onChange={(e) => onSheet(e.target.value)} title="Sheet" style={{ maxWidth: 200 }}>
          {dataset.sheets.map((s) => (
            <option key={s} value={s}>Sheet: {s}</option>
          ))}
        </select>
      )}
      <span className="spacer" />
      <QuickReport onReports={onReports} />
      <button className="btn" onClick={onExport} title="Download the filtered rows as CSV">
        <Icon name="download" size={15} /> Export CSV
      </button>
      <button className="btn icon" style={{ width: 32, height: 32 }} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="Toggle dark mode" aria-label="Toggle dark mode">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
    </header>
  )
}
