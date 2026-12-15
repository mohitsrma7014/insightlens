import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { useApp } from '../lib/context'
import { useAnalysis } from '../lib/useAnalysis'
import { fmt, fmtM } from '../lib/format'
import { reducedMotion } from '../lib/motion'
import { Card, Empty, ErrorBox, Field, Loading, Seg, Select } from './ui'

/* Diverging scale: below baseline = cool (blue), baseline = neutral gray, above = warm (orange). */
const COOL = [37, 125, 224]
const MID = [150, 155, 165]
const WARM = [244, 114, 48]
function mix(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t))
}
export function divergingColor(value, overall, lo, hi) {
  if (value >= overall) {
    const t = hi > overall ? Math.min(1, (value - overall) / (hi - overall)) : 0
    return mix(MID, WARM, Math.pow(t, 0.8))
  }
  const t = overall > lo ? Math.min(1, (overall - value) / (overall - lo)) : 0
  return mix(MID, COOL, Math.pow(t, 0.8))
}
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`

function textSprite(text, color, size = 34) {
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')
  ctx.font = `600 ${size}px Segoe UI, system-ui, sans-serif`
  const w = Math.ceil(ctx.measureText(text).width) + 16
  c.width = w
  c.height = size + 14
  ctx.font = `600 ${size}px Segoe UI, system-ui, sans-serif`
  ctx.fillStyle = color
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 8, c.height / 2)
  const tex = new THREE.CanvasTexture(c)
  tex.anisotropy = 4
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false })
  const s = new THREE.Sprite(mat)
  const scale = 0.011
  s.scale.set(c.width * scale, c.height * scale, 1)
  return s
}

/** Interactive 3D bar map: drag to rotate, scroll to zoom, hover for values, click to drill in. */
function Bars3D({ data, height = 420, onPick }) {
  const { theme } = useApp()
  const wrap = useRef(null)
  const pickRef = useRef(onPick)
  const [tip, setTip] = useState(null)
  useEffect(() => {
    pickRef.current = onPick
  }, [onPick])

  useEffect(() => {
    const el = wrap.current
    if (!el || !data?.cells?.length) return
    const W = el.clientWidth
    const H = height
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(W, H)
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(38, W / H, 0.1, 200)
    scene.add(new THREE.AmbientLight(0xffffff, theme === 'dark' ? 0.55 : 0.75))
    const key = new THREE.DirectionalLight(0xffffff, 1.1)
    key.position.set(6, 12, 8)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0x9887ef, 0.5)
    rim.position.set(-8, 6, -6)
    scene.add(rim)

    const { xs, ys, cells, overall } = data
    const gap = 1.15
    const ox = ((xs.length - 1) * gap) / 2
    const oz = ((ys.length - 1) * gap) / 2
    const vals = cells.map((c) => c.value)
    const lo = Math.min(...vals, overall)
    const hi = Math.max(...vals, overall)
    const maxH = 4.2
    const hOf = (v) => 0.08 + (hi > 0 ? (v / hi) * maxH : 0)

    // floor + grid
    const floorColor = theme === 'dark' ? 0x1b2130 : 0xe6eaf2
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(xs.length * gap + 1.2, ys.length * gap + 1.2),
      new THREE.MeshStandardMaterial({ color: floorColor, roughness: 0.95, transparent: true, opacity: 0.85 }),
    )
    floor.rotation.x = -Math.PI / 2
    floor.position.y = -0.01
    scene.add(floor)

    // baseline plane (overall average) for reference
    const basePlane = new THREE.Mesh(
      new THREE.PlaneGeometry(xs.length * gap + 0.6, ys.length * gap + 0.6),
      new THREE.MeshBasicMaterial({ color: theme === 'dark' ? 0xffffff : 0x111827, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }),
    )
    basePlane.rotation.x = -Math.PI / 2
    basePlane.position.y = hOf(overall)
    scene.add(basePlane)
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(basePlane.geometry),
      new THREE.LineDashedMaterial({ color: theme === 'dark' ? 0xffffff : 0x111827, transparent: true, opacity: 0.35, dashSize: 0.2, gapSize: 0.12 }),
    )
    edge.rotation.x = -Math.PI / 2
    edge.position.y = hOf(overall)
    edge.computeLineDistances()
    scene.add(edge)

    const bars = []
    const geo = new THREE.BoxGeometry(0.82, 1, 0.82)
    geo.translate(0, 0.5, 0)
    cells.forEach((c) => {
      const xi = xs.indexOf(c.x)
      const zi = ys.indexOf(c.y)
      if (xi < 0 || zi < 0) return
      const col = divergingColor(c.value, overall, lo, hi)
      const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(rgb(col)), roughness: 0.35, metalness: 0.15, emissive: 0x000000 })
      const m = new THREE.Mesh(geo, mat)
      m.position.set(xi * gap - ox, 0, zi * gap - oz)
      m.userData = { cell: c, target: hOf(c.value) }
      m.scale.y = reducedMotion() ? m.userData.target : 0.001
      scene.add(m)
      bars.push(m)
    })

    const labelColor = theme === 'dark' ? '#9aa3b2' : '#5b6474'
    xs.forEach((x, i) => {
      const s = textSprite(String(x).slice(0, 14), labelColor)
      s.position.set(i * gap - ox, 0.05, oz + 0.75 + s.scale.y)
      scene.add(s)
    })
    ys.forEach((y, i) => {
      const s = textSprite(String(y).slice(0, 14), labelColor)
      s.position.set(ox + 0.75 + s.scale.x / 2, 0.05, i * gap - oz)
      scene.add(s)
    })

    // camera orbit
    const span = Math.max(xs.length, ys.length) * gap
    let radius = span * 0.95 + 4.5
    // Start side-on to the longer axis so all its labels are readable
    let theta = ys.length > xs.length ? Math.PI / 2 - 0.5 : 0.5
    let phi = 0.98
    const place = () => {
      camera.position.set(radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi), radius * Math.sin(phi) * Math.cos(theta))
      camera.lookAt(0, 0.9, 0)
    }
    place()

    let dragging = false
    let moved = false
    let last = [0, 0]
    let auto = !reducedMotion()
    const ray = new THREE.Raycaster()
    const mouse = new THREE.Vector2()
    let hovered = null

    const pick = (e) => {
      const r = renderer.domElement.getBoundingClientRect()
      mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1
      mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1
      ray.setFromCamera(mouse, camera)
      const hit = ray.intersectObjects(bars)[0]
      return { hit: hit?.object || null, x: e.clientX - r.left, y: e.clientY - r.top }
    }
    const onDown = (e) => {
      dragging = true
      moved = false
      auto = false
      last = [e.clientX, e.clientY]
    }
    const onMove = (e) => {
      if (dragging) {
        const dx = e.clientX - last[0]
        const dy = e.clientY - last[1]
        if (Math.abs(dx) + Math.abs(dy) > 2) moved = true
        theta -= dx * 0.008
        phi = Math.min(1.45, Math.max(0.25, phi - dy * 0.006))
        last = [e.clientX, e.clientY]
        place()
      }
      const { hit, x, y } = pick(e)
      if (hovered && hovered !== hit) hovered.material.emissive.setHex(0x000000)
      hovered = hit
      if (hit) {
        hit.material.emissive.setHex(0x333333)
        setTip({ x, y, cell: hit.userData.cell })
      } else setTip(null)
    }
    const onUp = (e) => {
      if (!dragging) return // the press started somewhere else on the page
      if (!moved) {
        const { hit } = pick(e)
        if (hit) pickRef.current?.(hit.userData.cell)
      }
      dragging = false
    }
    const onLeave = () => {
      dragging = false
      if (hovered) hovered.material.emissive.setHex(0x000000)
      hovered = null
      setTip(null)
    }
    const onWheel = (e) => {
      e.preventDefault()
      radius = Math.min(span * 3 + 10, Math.max(span * 0.6 + 3, radius * (1 + Math.sign(e.deltaY) * 0.08)))
      place()
    }
    const cvs = renderer.domElement
    cvs.addEventListener('pointerdown', onDown)
    cvs.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    cvs.addEventListener('pointerleave', onLeave)
    cvs.addEventListener('wheel', onWheel, { passive: false })

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth
      renderer.setSize(w, H)
      camera.aspect = w / H
      camera.updateProjectionMatrix()
    })
    ro.observe(el)

    let raf
    const t0 = performance.now()
    const loop = (now) => {
      const t = (now - t0) / 1000
      bars.forEach((b, i) => {
        const delay = (i % 12) * 0.03 + Math.floor(i / 12) * 0.04
        const k = Math.min(1, Math.max(0, (t - delay) / 0.9))
        const e = 1 - Math.pow(1 - k, 3)
        b.scale.y = Math.max(0.001, b.userData.target * e)
      })
      if (auto) {
        theta += 0.0018
        place()
      }
      renderer.render(scene, camera)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      cvs.removeEventListener('pointerdown', onDown)
      cvs.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      cvs.removeEventListener('pointerleave', onLeave)
      cvs.removeEventListener('wheel', onWheel)
      scene.traverse((o) => {
        o.geometry?.dispose?.()
        if (o.material) {
          o.material.map?.dispose?.()
          o.material.dispose?.()
        }
      })
      renderer.dispose()
      el.removeChild(cvs)
    }
  }, [data, height, theme])

  return (
    <div className="three-wrap" ref={wrap} style={{ height }}>
      {tip && (
        <div className="three-tip tooltip" style={{ left: tip.x, top: tip.y }}>
          <div className="tt-title">{tip.cell.x} · {tip.cell.y}</div>
          <div className="tt-row"><i style={{ background: rgb(divergingColor(tip.cell.value, data.overall, Math.min(...data.cells.map((c) => c.value)), Math.max(...data.cells.map((c) => c.value)))) }} /><b>{data.is_rate ? `${(tip.cell.value * 100).toFixed(1)}%` : fmtM(tip.cell.value, data.format)}</b><span>vs {data.is_rate ? `${(data.overall * 100).toFixed(1)}%` : fmtM(data.overall, data.format)} overall</span></div>
          <div className="tt-row"><span>{tip.cell.count.toLocaleString()} rows</span></div>
          <div className="tt-hint">Click to filter</div>
        </div>
      )}
      <div className="three-hint">Drag to rotate · scroll to zoom · dashed plane = overall average</div>
    </div>
  )
}

function Heatmap({ data, onPick }) {
  const vals = data.cells.map((c) => c.value)
  const lo = Math.min(...vals, data.overall)
  const hi = Math.max(...vals, data.overall)
  const byKey = Object.fromEntries(data.cells.map((c) => [`${c.x}|${c.y}`, c]))
  const fmtV = (v) => (data.is_rate ? `${(v * 100).toFixed(0)}%` : data.format === 'percent' ? `${v.toFixed(1)}%` : fmt(v))
  return (
    <div style={{ overflowX: 'auto' }}>
      <div className="heat" style={{ gridTemplateColumns: `110px repeat(${data.xs.length}, minmax(46px, 1fr))` }}>
        <div />
        {data.xs.map((x) => <div key={x} className="hl top" title={x}>{x}</div>)}
        {data.ys.map((y, yi) => (
          <div key={y} style={{ display: 'contents' }}>
            <div className="hl" title={y}>{y}</div>
            {data.xs.map((x, xi) => {
              const c = byKey[`${x}|${y}`]
              if (!c) return <div key={x} className="hc" style={{ background: 'var(--surface-2)', cursor: 'default' }} />
              const col = divergingColor(c.value, data.overall, lo, hi)
              const light = col[0] * 0.299 + col[1] * 0.587 + col[2] * 0.114 > 150
              return (
                <div key={x} className="hc" style={{ background: rgb(col), color: light ? '#111' : '#fff', animationDelay: `${(xi + yi) * 0.015}s` }} title={`${x} · ${y}: ${fmtV(c.value)} (${c.count} rows)`} onClick={() => onPick(c)}>
                  {fmtV(c.value)}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Two-factor hot-spot map (3D or heatmap). */
export default function FactorMap({ target, defaultX, defaultY, title = 'Problem hot-spots', sub }) {
  const { dataset, cols, filters, addFilter } = useApp()
  const usable = useMemo(() => cols.category.filter((c) => c !== target?.column && cols.info[c].unique >= 2 && cols.info[c].unique <= 40), [cols, target?.column])
  const [x, setX] = useState(defaultX && usable.includes(defaultX) ? defaultX : usable[0])
  const [y, setY] = useState(defaultY && usable.includes(defaultY) && defaultY !== x ? defaultY : usable.find((c) => c !== (defaultX || usable[0])))
  const [mode, setMode] = useState('3d')

  useEffect(() => {
    if (defaultX && usable.includes(defaultX)) setX(defaultX)
    if (defaultY && usable.includes(defaultY)) setY(defaultY)
  }, [defaultX, defaultY, usable])

  const body = { x, y, target: target?.column || target?.measure ? target : null, filters }
  const { data, loading, error } = useAnalysis(dataset.id, 'matrix', body, !!(x && y && x !== y))
  const onPick = useMemo(() => (c) => { addFilter({ column: x, op: 'in', value: [c.x] }); addFilter({ column: y, op: 'in', value: [c.y] }) }, [x, y, addFilter])

  if (usable.length < 2) return null
  const vals = data?.cells?.map((c) => c.value) || []
  const lo = vals.length ? Math.min(...vals) : 0
  const hi = vals.length ? Math.max(...vals) : 0
  const fv = (v) => (data?.is_rate ? `${(v * 100).toFixed(1)}%` : fmtM(v, data?.format))

  return (
    <Card
      title={title}
      sub={sub || (data ? `${data.label} for every ${x} × ${y} combination — orange = worse than average, blue = better` : null)}
      actions={<Seg value={mode} onChange={setMode} options={[{ value: '3d', label: '3D' }, { value: 'heat', label: 'Heatmap' }]} />}
    >
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <Field label="Across"><Select value={x} onChange={setX} options={usable.filter((c) => c !== y)} /></Field>
        <Field label="And"><Select value={y} onChange={setY} options={usable.filter((c) => c !== x)} /></Field>
      </div>
      {error && <ErrorBox error={error} />}
      {loading && !data && <Loading height={380} />}
      {data && !data.cells.length && <Empty>Not enough rows in these combinations.</Empty>}
      {data?.cells?.length > 0 && (
        <div style={{ opacity: loading ? 0.6 : 1, transition: 'opacity .2s' }}>
          {mode === '3d' ? <Bars3D data={data} onPick={onPick} /> : <Heatmap data={data} onPick={onPick} />}
          <div className="scale-bar">
            <span>{fv(lo)}</span>
            <span className="g" style={{ background: `linear-gradient(90deg, ${rgb(divergingColor(lo, data.overall, lo, hi))}, ${rgb(MID)}, ${rgb(divergingColor(hi, data.overall, lo, hi))})` }} />
            <span>{fv(hi)}</span>
            <span className="muted">· overall {fv(data.overall)} · colour = difference from overall{mode === '3d' ? ', height = value' : ''}</span>
          </div>
        </div>
      )}
    </Card>
  )
}
