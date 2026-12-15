import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { Loading } from './ui'

const ICON = { driver: '◎', combo: '⊕', pareto: '▮', trend: '↗', anomaly: '⚡', quality: '⚠' }
const TAB_LABEL = { rootcause: 'Root cause', pareto: 'Pareto', trends: 'Trends', anomalies: 'Anomalies', quality: 'Data quality' }

export function useSummary() {
  const { dataset, filters } = useApp()
  return useAnalysis(dataset.id, 'summary', { filters })
}

/** Auto-generated findings across all analyses; each card opens the tab with the details. */
export default function SmartInsights({ summary, loading }) {
  const { goTab } = useApp()
  if (loading && !summary) return <Loading height={150} />
  const items = summary?.insights || []
  if (!items.length) return null
  return (
    <div className="smart">
      <div className="smart-inner">
        <div className="smart-head">
          <span className="spark-ico">✦</span>
          <div>
            <div className="card-title">Smart insights</div>
            <div className="card-sub">
              Found automatically{summary.target ? ` by explaining ${summary.target.measure || (summary.target.value ? `${summary.target.column} = '${summary.target.value}'` : summary.target.column)}` : ''}. Click a card for details.
            </div>
          </div>
        </div>
        <div className="smart-grid">
          {items.map((it, i) => (
            <button key={i} className={`insight ${it.severity}`} onClick={() => goTab(it.tab)}>
              <div className="it-top">
                <span className="it-ico">{ICON[it.type] || '•'}</span>
                <span className="it-title">{it.title}</span>
              </div>
              <div className="it-text">{it.text}</div>
              <span className="it-go">Open {TAB_LABEL[it.tab]} →</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
