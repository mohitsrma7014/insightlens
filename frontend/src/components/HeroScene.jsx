import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { reducedMotion } from '../lib/motion'

/** Decorative animated 3D "data landscape" behind the welcome screen. */
export default function HeroScene({ theme }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    } catch {
      return // WebGL not available — the page still works without the effect
    }
    const size = () => [el.clientWidth, el.clientHeight]
    let [W, H] = size()
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(W, H)
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.fog = new THREE.Fog(theme === 'dark' ? 0x070a12 : 0xeef1f7, 14, 34)
    const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 100)
    camera.position.set(0, 7.5, 15)
    camera.lookAt(0, 0, -2)
    scene.add(new THREE.AmbientLight(0xffffff, 0.6))
    const l = new THREE.DirectionalLight(0xffffff, 1)
    l.position.set(5, 10, 6)
    scene.add(l)

    const N = 26
    const geo = new THREE.BoxGeometry(0.5, 1, 0.5)
    geo.translate(0, 0.5, 0)
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.2 }), N * N)
    const c1 = new THREE.Color(0x338ced)
    const c2 = new THREE.Color(0x9887ef)
    const c3 = new THREE.Color(0x00a888)
    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    scene.add(mesh)

    let raf
    const t0 = performance.now()
    const still = reducedMotion()
    const frame = (now) => {
      const t = still ? 2 : (now - t0) / 1000
      let i = 0
      for (let x = 0; x < N; x++) {
        for (let z = 0; z < N; z++) {
          const px = (x - N / 2) * 0.72
          const pz = (z - N / 2) * 0.72 - 4
          const h = 0.15 + 1.4 * (Math.sin(px * 0.55 + t * 0.9) * Math.cos(pz * 0.45 + t * 0.6) + 1) + 0.6 * Math.max(0, Math.sin(Math.hypot(px, pz + 4) * 0.7 - t * 1.4))
          dummy.position.set(px, 0, pz)
          dummy.scale.set(1, h, 1)
          dummy.updateMatrix()
          mesh.setMatrixAt(i, dummy.matrix)
          const k = Math.min(1, h / 3.4)
          col.copy(c1).lerp(k > 0.5 ? c2 : c3, Math.abs(k - 0.5) * 2)
          mesh.setColorAt(i, col)
          i++
        }
      }
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor.needsUpdate = true
      scene.rotation.y = Math.sin(t * 0.08) * 0.25
      renderer.render(scene, camera)
      if (!still) raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    const ro = new ResizeObserver(() => {
      ;[W, H] = size()
      renderer.setSize(W, H)
      camera.aspect = W / H
      camera.updateProjectionMatrix()
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      geo.dispose()
      mesh.material.dispose()
      renderer.dispose()
      el.removeChild(renderer.domElement)
    }
  }, [theme])
  return <div className="hero-canvas" ref={ref} />
}
