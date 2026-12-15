import { useId } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { fmt, fmtAxis, fmtM } from '../lib/format'
import { useApp } from '../lib/context'
import { reducedMotion } from '../lib/motion'

const anim = !reducedMotion()

const trunc = (s, n = 16) => {
  const t = String(s ?? '')
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

export function ChartTooltip({ active, payload, label, hint, pct, format }) {
  if (!active || !payload?.length) return null
  return (
    <div className="tooltip">
      <div className="tt-title">{label}</div>
      {payload
        .filter((p) => p.value !== null && p.value !== undefined)
        .map((p) => (
          <div className="tt-row" key={p.dataKey}>
            <i style={{ background: p.color || p.stroke || p.fill }} />
            <b>{pct ? fmt(p.value, { pct: true }) : format ? fmtM(p.value, format) : fmt(p.value)}</b>
            <span>{p.name === 'value' ? '' : p.name}</span>
          </div>
        ))}
      {hint && <div className="tt-hint">{hint}</div>}
    </div>
  )
}

export function Legend({ items }) {
  if (!items || items.length < 2) return null
  return (
    <div className="legend">
      {items.map((it) => (
        <span key={it.key}>
          <i style={{ background: it.color, ...(it.dashed ? { background: 'none', borderTop: `2px dashed ${it.color}`, height: 0 } : {}) }} />
          {it.label}
        </span>
      ))}
    </div>
  )
}

function axisProps(pal) {
  return {
    tick: { fill: pal.ink2, fontSize: 11.5 },
    tickLine: false,
    axisLine: { stroke: pal.axis },
  }
}

/**
 * Generic chart for the custom builder and simple breakdowns.
 * rows: [{x, <key>: number, ...}], keys: series keys, colors: {key: color}
 */
export function SeriesChart({ rows, keys, type = 'bar', colors, height = 280, onSelect, valueLabel, format, target }) {
  const tickFmt = (v) => fmtAxis(v, format)
  const { pal } = useApp()
  const uid = useId().replace(/:/g, '')
  const ax = axisProps(pal)
  const grid = <CartesianGrid stroke={pal.grid} vertical={false} />
  const hint = onSelect ? 'Click to filter by this value' : null
  const tt = <Tooltip content={<ChartTooltip hint={hint} format={format} />} cursor={{ fill: pal.grid, opacity: 0.5 }} />
  const nameOf = (k) => (k === 'value' ? valueLabel || 'Value' : k)
  const click = onSelect ? (d) => onSelect(d?.payload?.x ?? d?.x) : undefined
  const legend = <Legend items={keys.length > 1 ? keys.map((k) => ({ key: k, label: k, color: colors[k] })) : null} />
  const many = rows.length > 8

  if (type === 'line' || type === 'area') {
    const Chart = type === 'line' ? LineChart : AreaChart
    return (
      <>
        {legend}
        <ResponsiveContainer width="100%" height={height}>
          <Chart data={rows} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
            <defs>
              {keys.map((k, i) => (
                <linearGradient key={k} id={`ga-${uid}-${i}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor={colors[k]} stopOpacity={0.4} />
                  <stop offset="1" stopColor={colors[k]} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
            {grid}
            <XAxis dataKey="x" {...ax} tickFormatter={(v) => trunc(v, 12)} minTickGap={16} />
            <YAxis {...ax} axisLine={false} tickFormatter={tickFmt} width={56} />
            <Tooltip content={<ChartTooltip format={format} />} cursor={{ stroke: pal.axis, strokeWidth: 1 }} />
            {target != null && <ReferenceLine y={target} stroke={pal.critical} strokeDasharray="5 4" label={{ value: `Target ${fmtM(target, format)}`, position: 'insideTopRight', fill: pal.critical, fontSize: 11 }} />}
            {keys.map((k) =>
              type === 'line' ? (
                <Line key={k} dataKey={k} name={nameOf(k)} stroke={colors[k]} strokeWidth={2} dot={rows.length <= 24 ? { r: 3, strokeWidth: 0, fill: colors[k] } : false} activeDot={{ r: 5, stroke: pal.surface, strokeWidth: 2 }} connectNulls isAnimationActive={anim} />
              ) : (
                <Area key={k} dataKey={k} name={nameOf(k)} stroke={colors[k]} fill={`url(#ga-${uid}-${keys.indexOf(k)})`} fillOpacity={1} strokeWidth={2} stackId={keys.length > 1 ? 's' : undefined} isAnimationActive={anim} />
              ),
            )}
          </Chart>
        </ResponsiveContainer>
      </>
    )
  }

  const horizontal = type === 'hbar'
  const stacked = type === 'stacked'
  const lastKey = keys[keys.length - 1]
  const radius = (k) => {
    if (stacked && k !== lastKey) return 0
    return horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]
  }
  const h = horizontal ? Math.max(height, rows.length * 28 + 40) : height

  return (
    <>
      {legend}
      <ResponsiveContainer width="100%" height={h}>
        <BarChart data={rows} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 16, bottom: many && !horizontal ? 24 : 4, left: 0 }} barCategoryGap="22%" barGap={2}>
          <defs>
            {keys.map((k, i) => (
              <linearGradient key={k} id={`gb-${uid}-${i}`} x1={horizontal ? '1' : '0'} x2="0" y1="0" y2={horizontal ? '0' : '1'}>
                <stop offset="0" stopColor={colors[k]} stopOpacity={1} />
                <stop offset="1" stopColor={colors[k]} stopOpacity={stacked ? 0.85 : 0.55} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid stroke={pal.grid} vertical={horizontal} horizontal={!horizontal} />
          {horizontal ? (
            <>
              <XAxis type="number" {...ax} axisLine={false} tickFormatter={tickFmt} />
              <YAxis type="category" dataKey="x" {...ax} width={130} tickFormatter={(v) => trunc(v, 18)} interval={0} />
            </>
          ) : (
            <>
              <XAxis dataKey="x" {...ax} interval={many ? 'preserveStartEnd' : 0} tickFormatter={(v) => trunc(v, many ? 10 : 14)} angle={many ? -30 : 0} textAnchor={many ? 'end' : 'middle'} height={many ? 50 : 30} />
              <YAxis {...ax} axisLine={false} tickFormatter={tickFmt} width={56} />
            </>
          )}
          {tt}
          {target != null && (horizontal
            ? <ReferenceLine x={target} stroke={pal.critical} strokeDasharray="5 4" label={{ value: `Target ${fmtM(target, format)}`, position: 'insideTopRight', fill: pal.critical, fontSize: 11 }} />
            : <ReferenceLine y={target} stroke={pal.critical} strokeDasharray="5 4" label={{ value: `Target ${fmtM(target, format)}`, position: 'insideTopRight', fill: pal.critical, fontSize: 11 }} />)}
          {keys.map((k) => (
            <Bar
              key={k}
              dataKey={k}
              name={nameOf(k)}
              fill={`url(#gb-${uid}-${keys.indexOf(k)})`}
              stackId={stacked ? 's' : undefined}
              radius={radius(k)}
              maxBarSize={46}
              stroke={stacked ? pal.surface : undefined}
              strokeWidth={stacked ? 1 : 0}
              onClick={click}
              style={onSelect ? { cursor: 'pointer' } : undefined}
              isAnimationActive={anim}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </>
  )
}

/** Pareto: share of total per category + cumulative share. One % axis (no dual axis). */
export function ParetoChart({ rows, onSelect, height = 340 }) {
  const { pal } = useApp()
  const ax = axisProps(pal)
  const many = rows.length > 10
  return (
    <>
      <Legend
        items={[
          { key: 'v', label: 'Vital few (share of total)', color: pal.series[0] },
          { key: 't', label: 'Other values', color: pal.soft },
          { key: 'c', label: 'Cumulative %', color: pal.series[1] },
        ]}
      />
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: many ? 24 : 4, left: 0 }} barCategoryGap="18%">
          <CartesianGrid stroke={pal.grid} vertical={false} />
          <XAxis dataKey="x" {...ax} interval={0} tickFormatter={(v) => trunc(v, many ? 10 : 14)} angle={many ? -30 : 0} textAnchor={many ? 'end' : 'middle'} height={many ? 56 : 30} />
          <YAxis {...ax} axisLine={false} domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} tickFormatter={(v) => `${v}%`} width={44} />
          <Tooltip content={<ChartTooltip pct hint={onSelect ? 'Click a bar to filter' : null} />} cursor={{ fill: pal.grid, opacity: 0.5 }} />
          <ReferenceLine y={80} stroke={pal.ink2} strokeDasharray="4 4" label={{ value: '80%', position: 'insideTopRight', fill: pal.ink2, fontSize: 11 }} />
          <Bar dataKey="share" name="Share of total" radius={[4, 4, 0, 0]} maxBarSize={44} onClick={onSelect ? (d) => onSelect(d?.payload?.x ?? d?.x) : undefined} style={onSelect ? { cursor: 'pointer' } : undefined} isAnimationActive={anim}>
            {rows.map((r) => (
              <Cell key={r.x} fill={r.vital ? pal.series[0] : pal.soft} />
            ))}
          </Bar>
          <Line dataKey="cumulative" name="Cumulative" stroke={pal.series[1]} strokeWidth={2} dot={{ r: 3, fill: pal.series[1], strokeWidth: 0 }} isAnimationActive={anim} />
        </ComposedChart>
      </ResponsiveContainer>
    </>
  )
}

/** Time series with its expected baseline and anomaly markers. */
export function AnomalyChart({ rows, valueLabel, height = 320, format }) {
  const { pal } = useApp()
  const ax = axisProps(pal)
  const dot = (props) => {
    const { cx, cy, payload, index } = props
    if (!payload?.anomaly || cx == null || cy == null) return <g key={`d${index}`} />
    const up = payload.z > 0
    return (
      <g key={`d${index}`}>
        <circle cx={cx} cy={cy} r={7} fill={up ? pal.critical : pal.serious} stroke={pal.surface} strokeWidth={2} />
        <text x={cx} y={up ? cy - 12 : cy + 20} textAnchor="middle" fontSize={11} fontWeight={700} fill={pal.ink}>
          {up ? '▲' : '▼'}
        </text>
      </g>
    )
  }
  return (
    <>
      <Legend
        items={[
          { key: 'v', label: valueLabel || 'Value', color: pal.series[0] },
          { key: 'b', label: 'Expected (rolling median)', color: pal.ink2, dashed: true },
          { key: 's', label: '▲ Spike', color: pal.critical },
          { key: 'd', label: '▼ Drop', color: pal.serious },
        ]}
      />
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={rows} margin={{ top: 18, right: 16, bottom: 4, left: 0 }}>
          <CartesianGrid stroke={pal.grid} vertical={false} />
          <XAxis dataKey="x" {...ax} minTickGap={20} />
          <YAxis {...ax} axisLine={false} tickFormatter={(v) => fmtAxis(v, format)} width={56} />
          <Tooltip content={<ChartTooltip format={format} />} cursor={{ stroke: pal.axis }} />
          <Line dataKey="baseline" name="Expected" stroke={pal.ink2} strokeDasharray="5 4" strokeWidth={1.5} dot={false} isAnimationActive={anim} />
          <Line dataKey="value" name={valueLabel || 'Value'} stroke={pal.series[0]} strokeWidth={2} dot={dot} activeDot={{ r: 5 }} isAnimationActive={anim} />
        </ComposedChart>
      </ResponsiveContainer>
    </>
  )
}

/** Small table version of any chart (accessibility + exact numbers). */
export function ChartTable({ rows, keys, xLabel = 'Category', valueLabel, format }) {
  return (
    <div className="table-wrap" style={{ maxHeight: 320 }}>
      <table className="t">
        <thead>
          <tr>
            <th>{xLabel}</th>
            {keys.map((k) => (
              <th className="n" key={k}>
                {k === 'value' ? valueLabel || 'Value' : k}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.x}>
              <td>{r.x}</td>
              {keys.map((k) => (
                <td className="n" key={k}>
                  {format ? fmtM(r[k], format) : fmt(r[k], { compact: false })}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
