import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js'
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js'
import { Box, Grid3x3, Pause, Play, RotateCcw } from 'lucide-react'
import { cx } from '../ui'
import { parseDds } from '../../lib/dds'
import { matchPictures } from '../../lib/preview'

/**
 * AI Studio's viewers that need WebGL: 3D models (turn them with the mouse) and game textures
 * (DDS, TGA) a browser can't show by itself. Loaded only when one is opened.
 */

const ext = (path: string): string => path.toLowerCase().split('.').pop() ?? ''

function useRenderer(host: React.RefObject<HTMLDivElement | null>, setup: (r: THREE.WebGLRenderer, size: () => { w: number; h: number }) => (() => void) | void, deps: unknown[], onNoGl?: () => void) {
  useEffect(() => {
    const el = host.current
    if (!el) return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false })
    } catch {
      // No WebGL (a computer without a usable graphics driver).
      onNoGl?.()
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    el.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'
    const size = () => ({ w: el.clientWidth || 1, h: el.clientHeight || 1 })
    const { w, h } = size()
    renderer.setSize(w, h)
    const cleanup = setup(renderer, size)
    return () => { cleanup?.(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/** A model, lit, centred and fitted, turned with the mouse. */
/** Pictures to put on a model's materials, by material name ('*' for any), as URLs. */
export type ModelTextures = Record<string, { color?: string; normal?: string }>

/**
 * `pictures`: colour pictures to match to materials by name when `textures` doesn't place them
 * (name without extension → URL). `onDressed` hears which picture went on which material.
 */
export function ModelView({ url, path, className, textures, game, pictures, onDressed }: { url: string; path: string; className?: string; textures?: ModelTextures; game?: boolean; pictures?: Record<string, string>; onDressed?: (pairs: Array<[string, string]>) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ error?: string; loading: boolean; stats?: string; animated?: boolean }>({ loading: true })
  const [wire, setWire] = useState(false)
  const [playing, setPlaying] = useState(true)
  const api = useRef<{ wire: (on: boolean) => void; play: (on: boolean) => void; reset: () => void }>(null)

  useRenderer(host, (renderer, size) => {
    const scene = new THREE.Scene()
    const { w, h } = size()
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.01, 10_000)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 2)
    sun.position.set(3, 5, 4)
    scene.add(sun)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    let mixer: THREE.AnimationMixer | null = null
    let model: THREE.Object3D | null = null
    let home = { pos: new THREE.Vector3(0, 0, 5), target: new THREE.Vector3() }
    const clock = new THREE.Clock()
    let running = true
    let animate = true

    const fit = (obj: THREE.Object3D): void => {
      const box = new THREE.Box3().setFromObject(obj)
      const centre = box.getCenter(new THREE.Vector3())
      const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.001)
      const dist = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.1
      camera.near = dist / 1000
      camera.far = dist * 1000
      camera.updateProjectionMatrix()
      home = { pos: centre.clone().add(new THREE.Vector3(dist * 0.6, dist * 0.4, dist * 0.7)), target: centre }
      camera.position.copy(home.pos)
      controls.target.copy(centre)
      const grid = new THREE.GridHelper(radius * 4, 20, 0x888888, 0x555555)
      grid.position.y = box.min.y
      ;(grid.material as THREE.Material).opacity = 0.25
      ;(grid.material as THREE.Material).transparent = true
      scene.add(grid)
    }

    // Only Himo's own files: a model or its .mtl naming a web address (a texture "on a server")
    // isn't fetched.
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((u) => (/^(himo-mod|himo-studio|blob|data):/i.test(u) ? u : 'data:,'))
    // The game's pictures on the materials (glTF's way up: not flipped).
    const loader = new THREE.TextureLoader(manager)
    const byName = new Map(Object.entries(textures ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
    // Each picture once, whichever materials wear it.
    const pictured = new Map<string, Promise<THREE.Texture>>()
    let gone = false
    const picture = (src: string, color: boolean): Promise<THREE.Texture> => {
      const have = pictured.get(src)
      if (have) return have
      const work = loadPicture(src, color)
      pictured.set(src, work)
      return work
    }
    const loadPicture = async (src: string, color: boolean): Promise<THREE.Texture> => {
      // A DDS (a Bethesda mesh's, or a Unity bundle's): compressed as it is for the GPU.
      if (/\.dds$/i.test(src)) {
        const buf = await (await fetch(src)).arrayBuffer()
        const d = parseDds(buf)
        const next = d.block ? new THREE.CompressedTexture([{ data: d.data, width: d.width, height: d.height }], d.width, d.height, d.format as THREE.CompressedPixelFormat) : new THREE.DataTexture(d.data, d.width, d.height, THREE.RGBAFormat)
        next.wrapS = next.wrapT = THREE.RepeatWrapping
        next.minFilter = next.magFilter = THREE.LinearFilter // no smaller copies to blend with
        // Not turned over: a .dds is top row first, as glTF's UVs count, and Unity's is bottom row
        // first, as its own do.
        next.flipY = false
        if (color) next.colorSpace = THREE.SRGBColorSpace
        next.needsUpdate = true
        return next
      }
      const t = await loader.loadAsync(src)
      t.flipY = false
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      if (color) t.colorSpace = THREE.SRGBColorSpace
      return t
    }
    const unplaced: THREE.MeshStandardMaterial[] = []
    const dress = (m: THREE.MeshStandardMaterial): void => {
      const tex = byName.get(m.name.toLowerCase()) ?? byName.get('*')
      if (!tex) { unplaced.push(m); return }
      if (tex.color) {
        m.color.set(0xffffff)
        void picture(tex.color, true).then((t) => wear(t, () => { m.map = t }, m), () => {})
      }
      if (tex.normal) {
        void picture(tex.normal, false).then((t) => wear(t, () => {
          m.normalMap = t
          // Bethesda's normal maps (the .dds ones) have green pointing down, as glTF's UVs do;
          // three expects up, and its glTF loader has turned it over once already.
          if (/\.dds$/i.test(tex.normal!)) m.normalScale.set(1, 1)
        }, m), () => {})
      }
    }
    /** Puts a picture on once it's here, unless the viewer closed meanwhile. */
    const wear = (t: THREE.Texture, put: () => void, m: THREE.MeshStandardMaterial): void => {
      if (gone) { t.dispose(); return }
      put()
      m.needsUpdate = true
    }

    const loaded = (obj: THREE.Object3D, clips: THREE.AnimationClip[] = []): void => {
      model = obj
      scene.add(obj)
      fit(obj)
      let verts = 0
      let tris = 0
      obj.traverse((o) => {
        // Both sides: game meshes are often open or wound either way, and this is for looking.
        const mat = (o as THREE.Mesh).material
        for (const x of Array.isArray(mat) ? mat : mat ? [mat] : []) {
          x.side = THREE.DoubleSide
          if (x instanceof THREE.MeshStandardMaterial) {
            // glTF's default is fully metallic, which with no reflections to show is black: an
            // exported game mesh that says nothing about it is more likely cloth or skin.
            if (!x.metalnessMap) x.metalness = Math.min(x.metalness, 0.1)
            // A game's vertex colours are usually data for its shaders (masks, often black), not
            // colours: drawn as colour they'd darken the whole model.
            if (game) { x.vertexColors = false; x.needsUpdate = true }
            dress(x)
          }
        }
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined
        if (!g?.attributes?.position) return
        verts += g.attributes.position.count
        tris += (g.index ? g.index.count : g.attributes.position.count) / 3
      })
      if (clips.length) { mixer = new THREE.AnimationMixer(obj); mixer.clipAction(clips[0]!).play() }
      // Materials nothing placed a picture on: one whose name shares words with theirs.
      if (pictures && unplaced.length) {
        const names = [...new Set(unplaced.map((m) => m.name))]
        const found = matchPictures(names, Object.keys(pictures))
        for (const m of unplaced) if (found[m.name]) { m.color.set(0xffffff); void picture(pictures[found[m.name]!]!, true).then((t) => wear(t, () => { m.map = t }, m), () => {}) }
        // Every material named, matched or not ('' for none): what the user sees, and can report.
        onDressed?.(names.map((n) => [n, found[n] ?? '']))
      }
      setState({ loading: false, stats: `${Math.round(verts).toLocaleString()} vertices · ${Math.round(tris).toLocaleString()} triangles${clips.length ? ` · ${clips.length} animation${clips.length === 1 ? '' : 's'}` : ''}`, animated: clips.length > 0 })
    }
    const failed = (e: unknown): void => setState({ loading: false, error: `Couldn’t open this model: ${(e as Error)?.message ?? e}` })
    const asMesh = (g: THREE.BufferGeometry): THREE.Mesh => {
      if (!g.attributes.normal) g.computeVertexNormals()
      return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xc8c2cc, roughness: 0.6, metalness: 0.05, vertexColors: !!g.attributes.color }))
    }

    const kind = ext(path)
    if (kind === 'glb' || kind === 'gltf') new GLTFLoader(manager).load(url, (g) => loaded(g.scene, g.animations), undefined, failed)
    else if (kind === 'fbx') new FBXLoader(manager).load(url, (g) => loaded(g, g.animations), undefined, failed)
    else if (kind === 'stl') new STLLoader(manager).load(url, (g) => loaded(asMesh(g)), undefined, failed)
    else if (kind === 'ply') new PLYLoader(manager).load(url, (g) => loaded(asMesh(g)), undefined, failed)
    else if (kind === 'obj') {
      // Its materials, if a .mtl of the same name is next to it.
      const mtl = url.replace(/\.obj$/i, '.mtl')
      new MTLLoader(manager).load(mtl, (m) => { m.preload(); new OBJLoader(manager).setMaterials(m).load(url, (o) => loaded(o), undefined, failed) }, undefined, () => new OBJLoader(manager).load(url, (o) => loaded(o), undefined, failed))
    } else failed(new Error('not a model Himo can show'))

    api.current = {
      wire: (on) => model?.traverse((o) => { const m = (o as THREE.Mesh).material; for (const x of Array.isArray(m) ? m : m ? [m] : []) (x as THREE.MeshStandardMaterial).wireframe = on }),
      play: (on) => { animate = on },
      reset: () => { camera.position.copy(home.pos); controls.target.copy(home.target) },
    }
    const resize = new ResizeObserver(() => { const s = size(); renderer.setSize(s.w, s.h); camera.aspect = s.w / s.h; camera.updateProjectionMatrix() })
    resize.observe(host.current!)
    const loop = (): void => {
      if (!running) return
      const dt = clock.getDelta()
      if (mixer && animate) mixer.update(dt)
      controls.update()
      renderer.render(scene, camera)
      requestAnimationFrame(loop)
    }
    loop()
    return () => {
      running = false
      gone = true
      resize.disconnect()
      controls.dispose()
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh
        mesh.geometry?.dispose()
        const m = mesh.material
        for (const x of Array.isArray(m) ? m : m ? [m] : []) { for (const v of Object.values(x)) if (v instanceof THREE.Texture) v.dispose(); x.dispose() }
      })
    }
  }, [url, path, game, JSON.stringify(textures ?? {}), JSON.stringify(pictures ?? {})], () => setState({ loading: false, error: 'This computer’s graphics can’t show 3D here (WebGL isn’t available).' }))

  useEffect(() => api.current?.wire(wire), [wire])
  useEffect(() => api.current?.play(playing), [playing])

  return (
    <div className={cx('relative overflow-hidden rounded-lg bg-[radial-gradient(circle_at_50%_40%,var(--color-surface-3),var(--color-surface-2))]', className)}>
      <div ref={host} className="absolute inset-0" />
      {state.loading && <div className="absolute inset-0 flex items-center justify-center text-xs text-muted">Loading the model…</div>}
      {state.error && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-danger">{state.error}</div>}
      {!state.loading && !state.error && (
        <>
          <div className="absolute top-2 left-2 flex gap-1">
            <ViewerButton label="Wireframe" on={wire} onClick={() => setWire((v) => !v)}><Grid3x3 className="size-3.5" /></ViewerButton>
            {state.animated && <ViewerButton label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying((v) => !v)}>{playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</ViewerButton>}
            <ViewerButton label="Reset the view" onClick={() => api.current?.reset()}><RotateCcw className="size-3.5" /></ViewerButton>
          </div>
          <div className="pointer-events-none absolute right-2 bottom-2 flex items-center gap-1 rounded-md bg-bg/70 px-2 py-1 text-[11px] text-muted"><Box className="size-3" />{state.stats} · drag to turn, scroll to zoom</div>
        </>
      )}
    </div>
  )
}

function ViewerButton({ label, on, onClick, children }: { label: string; on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button title={label} aria-label={label} onClick={onClick} className={cx('flex size-7 items-center justify-center rounded-md bg-bg/70 text-muted backdrop-blur hover:text-text', on && 'text-accent')}>{children}</button>
}

// Textures

/** A texture on a checkerboard, zoomed with the wheel and moved by dragging. */
export function TextureView({ url, path, className }: { url: string; path: string; className?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [info, setInfo] = useState<{ error?: string; text?: string }>({})

  useRenderer(host, (renderer, size) => {
    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableRotate = false
    controls.screenSpacePanning = true
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
    let running = true
    let aspect = 1
    const frame = (): void => {
      const { w, h } = size()
      renderer.setSize(w, h)
      const view = w / h
      // The picture's plane is 1 across its longer side; keep a margin around it.
      const pw = (aspect >= 1 ? 1 : aspect) * 0.55
      const ph = (aspect >= 1 ? 1 / aspect : 1) * 0.55
      const halfX = pw / ph > view ? pw : ph * view
      const halfY = halfX / view
      camera.left = -halfX; camera.right = halfX; camera.top = halfY; camera.bottom = -halfY
      camera.updateProjectionMatrix()
    }
    const show = (tex: THREE.Texture, width: number, height: number, label: string): void => {
      aspect = width / height
      tex.colorSpace = THREE.SRGBColorSpace
      tex.needsUpdate = true
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(aspect >= 1 ? 1 : aspect, aspect >= 1 ? 1 / aspect : 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true }))
      scene.add(mesh)
      frame()
      setInfo({ text: `${width} × ${height} · ${label}` })
    }
    const ok = (e: unknown) => setInfo({ error: `Couldn’t show this texture: ${(e as Error)?.message ?? e}` })
    if (ext(path) === 'tga') new TGALoader().load(url, (t) => show(t, t.image.width, t.image.height, 'TGA'), undefined, ok)
    else {
      fetch(url).then((r) => { if (!r.ok) throw new Error('the file isn’t there any more'); return r.arrayBuffer() }).then((buf) => {
        if (!running) return
        const d = parseDds(buf)
        if (d.block === 0) {
          const t = new THREE.DataTexture(d.data, d.width, d.height, THREE.RGBAFormat)
          t.flipY = !d.bottomUp
          t.magFilter = t.minFilter = THREE.LinearFilter
          show(t, d.width, d.height, `DDS ${d.label}`)
        } else {
          const t = new THREE.CompressedTexture([{ data: d.data, width: d.width, height: d.height }] as unknown as ImageData[], d.width, d.height, d.format as THREE.CompressedPixelFormat)
          t.minFilter = THREE.LinearFilter
          t.generateMipmaps = false
          // DDS rows run top to bottom; compressed textures can't be flipped on upload.
          if (!d.bottomUp) { t.repeat.set(1, -1); t.offset.set(0, 1) }
          show(t, d.width, d.height, `DDS ${d.label}`)
        }
      }).catch(ok)
    }
    const resize = new ResizeObserver(frame)
    resize.observe(host.current!)
    const loop = (): void => { if (!running) return; controls.update(); renderer.render(scene, camera); requestAnimationFrame(loop) }
    loop()
    return () => {
      running = false
      resize.disconnect()
      controls.dispose()
      scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); const mat = m.material as THREE.MeshBasicMaterial | undefined; mat?.map?.dispose(); mat?.dispose() })
    }
  }, [url, path], () => setInfo({ error: 'This computer’s graphics can’t show this texture here (WebGL isn’t available).' }))

  return (
    <div className={cx('checker relative overflow-hidden rounded-lg', className)}>
      <div ref={host} className="absolute inset-0" />
      {info.error && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-danger">{info.error}</div>}
      {info.text && <div className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-bg/70 px-2 py-1 text-[11px] text-muted">{info.text} · scroll to zoom, drag to move</div>}
    </div>
  )
}
