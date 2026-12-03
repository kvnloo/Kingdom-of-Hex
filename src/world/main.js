import * as T from 'three/webgpu'
import { MapControls } from 'three/addons/controls/MapControls.js'
import { loadWorld } from './data.js'
import { buildScene } from './scene.js'

const viewport = document.querySelector('#viewport')
const status = document.querySelector('#status')
const metrics = document.querySelector('#metrics')
const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000)
const look = new T.Vector3()
const projected = new T.Vector3()
const buttons = [...document.querySelectorAll('[data-view]')]
const toggles = ['cities', 'resources', 'routes'].map(id => document.getElementById(id))
const layers = Object.fromEntries(toggles.map(toggle => [toggle.id, toggle.checked]))
const preferGL = new URLSearchParams(location.search).get('backend') === 'webgl'
let world, atlas, controls, renderer, width, height, active, view = 'national'
let frameId = 0, generation = 0, labels = []
let resizePending = false

function resize() {
  width = viewport.clientWidth
  height = viewport.clientHeight
  camera.left = -width / 2
  camera.right = width / 2
  camera.top = height / 2
  camera.bottom = -height / 2
  camera.updateProjectionMatrix()
  renderer?.setSize(width, height)
}
function setView(name) {
  const b = world.bounds
  const place = world.places.find(c => c.name.startsWith(name === 'metro' ? 'San Francisco' : 'Denver'))
  const nationalFit = Math.min(width * 0.86 / (b.maxX - b.minX), height * 0.68 / (b.maxZ - b.minZ))
  if (name === 'national' || !place) look.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2)
  else look.set(place.x, 0, place.z)
  camera.position.copy(look).add(new T.Vector3(0, 185, name === 'national' ? 90 : 132))
  controls.target.copy(look)
  camera.zoom = name === 'national' ? nationalFit : name === 'regional' ? Math.max(12, nationalFit * 2.7) : Math.max(26, nationalFit * 6.5)
  controls.update()
  camera.updateProjectionMatrix()
  view = name
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === view))
}

function updateLabels(lod) {
  camera.updateMatrixWorld()
  const occupied = []
  for (const { place, el } of labels) {
    const min = [3800000, 650000, 100000][lod]
    el.hidden = true
    if (!layers.cities || place.population < min) continue
    projected.set(place.x, place.y + 0.38, place.z).project(camera)
    const x = (projected.x + 1) * width / 2, y = (1 - projected.y) * height / 2
    if (x < 40 || x > width - 140 || y < 132 || y > height - 120) continue
    const w = place.name.length * 7 + 16
    if (occupied.some(o => x < o.x + o.w && x + w > o.x && Math.abs(y - o.y) < 20)) continue
    occupied.push({ x, y, w })
    el.style.left = x + 'px'
    el.style.top = y + 'px'
    el.hidden = false
  }
}

function loop(id, backend) {
  let frames = 0, last = performance.now(), labelsDirty = true, lastLod
  controls.addEventListener('change', () => { labelsDirty = true })
  const tick = now => {
    if (id !== generation) return
    if (document.hidden) return
    if (resizePending) {
      resizePending = false
      resize()
      labelsDirty = true
    }
    try {
      const lod = atlas.update(camera.zoom, layers)
      if (labelsDirty || lastLod !== lod) {
        updateLabels(lod)
        labelsDirty = false
      }
      lastLod = lod
      renderer.render(atlas.scene, camera)
      frames++
      if (now - last >= 500) {
        metrics.value = (frames * 1000 / (now - last)).toFixed(1) + ' FPS  /  ' +
          renderer.info.render.drawCalls + ' DRAWS\n' + backend + '  /  LOD ' + lod +
          '\n' + world.tileCount.toLocaleString() + ' HEXES'
        frames = 0
        last = now
      }
      frameId = requestAnimationFrame(tick)
    } catch (error) {
      if (backend === 'WebGPU') recover(id, error)
      else {
        active = null
        status.hidden = false
        status.textContent = 'Rendering stopped. Reload to retry.'
        console.error(error)
      }
    }
  }
  active = () => {
    cancelAnimationFrame(frameId)
    if (!document.hidden && id === generation) {
      frames = 0
      last = performance.now()
      labelsDirty = true
      frameId = requestAnimationFrame(tick)
    }
  }
  active()
}

function recover(id, error) {
  if (id !== generation) return
  console.warn('Atlas graphics recovery:', error)
  start(true)
}

async function start(forceWebGL, savedView, retries = 3) {
  const id = ++generation
  cancelAnimationFrame(frameId)
  active = null
  const saved = savedView ?? (controls && { target: controls.target.clone(), position: camera.position.clone(), zoom: camera.zoom })
  controls?.dispose()
  controls = null
  try { renderer?.dispose() } catch (error) { console.warn('Disposing lost renderer:', error) }
  metrics.value = 'Starting renderer…'
  status.hidden = false
  status.textContent = saved ? 'Restoring graphics…' : 'Starting graphics…'
  const canvas = document.createElement('canvas')
  viewport.replaceChildren(canvas)
  const candidate = new T.WebGPURenderer({ canvas, antialias: false, forceWebGL })
  renderer = candidate
  candidate.onDeviceLost = info => {
    // A fresh canvas is required: a canvas cannot change context type.
    if (candidate.backend.isWebGPUBackend) recover(id, info)
  }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault()
    if (id !== generation) return
    cancelAnimationFrame(frameId)
    active = null
    metrics.value = 'Graphics context lost'
    status.hidden = false
    status.textContent = 'Waiting for graphics context…'
  })
  canvas.addEventListener('webglcontextrestored', () => recover(id, 'WebGL context restored'))
  try {
    await candidate.init()
    if (id !== generation) return
    candidate.setPixelRatio(Math.min(devicePixelRatio, 1.5))
    const backend = candidate.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2'
    // Three ignores intentionally destroyed devices; an active atlas still needs a new canvas.
    if (backend === 'WebGPU') candidate.backend.device.lost.then(info => recover(id, info))
    resize()
    controls = new MapControls(camera, canvas)
    controls.enableRotate = false
    controls.minZoom = 1
    controls.maxZoom = 70
    if (saved) {
      controls.target.copy(saved.target)
      camera.position.copy(saved.position)
      camera.zoom = saved.zoom
      camera.updateProjectionMatrix()
      controls.update()
    } else setView(view)
    status.hidden = true
    loop(id, backend)
  } catch (error) {
    if (id !== generation) return
    if (!forceWebGL) {
      console.warn('WebGPU initialization failed:', error)
      start(true, saved)
    } else if (retries > 0) {
      // Context creation can temporarily fail while the browser resets its GPU process.
      setTimeout(() => {
        if (id === generation) start(true, saved, retries - 1)
      }, (4 - retries) * 500)
    } else {
      status.hidden = false
      status.textContent = 'Graphics unavailable. Reload to retry.'
      console.error(error)
    }
  }
}

window.addEventListener('resize', () => { resizePending = true })
document.addEventListener('visibilitychange', () => active?.())
window.addEventListener('pageshow', () => active?.())
for (const button of buttons) button.addEventListener('click', () => { if (controls) setView(button.dataset.view) })
for (const toggle of toggles) toggle.addEventListener('change', () => {
  layers[toggle.id] = toggle.checked
  active?.()
})

try {
  world = await loadWorld(new URL(import.meta.env.BASE_URL + 'world-data/', location.href))
  atlas = await buildScene(world)
  labels = [...world.places].sort((a, b) => b.population - a.population).slice(0, 160).map(place => {
    const el = document.createElement('div')
    el.className = 'map-label'
    el.textContent = place.name
    el.hidden = true
    document.body.append(el)
    return { place, el }
  })
  await start(preferGL)
} catch (error) {
  status.textContent = 'The atlas could not load: ' + error.message
  console.error(error)
}
