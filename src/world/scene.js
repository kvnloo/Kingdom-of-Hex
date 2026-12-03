import * as T from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { detailLevel } from './data.js'

const base = import.meta.env.BASE_URL
const white = new T.MeshLambertMaterial()
const prism = new T.CylinderGeometry(1, 1, 1, 6)
const pin = new T.CylinderGeometry(0.8, 1, 1, 6)
const gem = new T.OctahedronGeometry(1)
const matrix = new T.Matrix4()
const color = new T.Color()

function instances(parent, geometry, material, items, transform) {
  if (!items.length) return null
  const batch = new T.InstancedMesh(geometry, material, items.length)
  for (let i = 0; i < items.length; i++) {
    const [x, y, z, sx, sy, sz, tint] = transform(items[i])
    matrix.makeScale(sx, sy, sz).setPosition(x, y, z)
    batch.setMatrixAt(i, matrix)
    if (tint) batch.setColorAt(i, color.set(tint))
  }
  batch.computeBoundingSphere()
  parent.add(batch)
  return batch
}

function lines(parent, points, color, opacity) {
  if (!points.length) return
  const geometry = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(points, 3))
  parent.add(new T.LineSegments(geometry, new T.LineBasicMaterial({ color, opacity, transparent: true, depthWrite: false })))
}

const point = (p, offset) => [p.x, p.y + offset, p.z]
const major = c => c.population >= 1800000

export async function buildScene(world) {
  const scene = new T.Scene()
  scene.background = new T.Color('#19435a')
  scene.add(new T.HemisphereLight(0xe8f7ff, 0xb7a283, 1.65))
  const sun = new T.DirectionalLight(0xffebc9, 1.8)
  sun.position.set(-90, 65, -40)
  scene.add(sun)
  const gltf = await new GLTFLoader().loadAsync(base + 'assets/models/hex-terrain.glb')
  const model = name => gltf.scene.getObjectByName(name)
  const grass = model('hex_grass')
  const town = model('building_townhall_yellow')
  const mine = model('mine')
  const chunks = world.chunks.map(data => {
    const root = new T.Group()
    scene.add(root)
    const coarse = instances(root, prism, white, data.tiles, t => {
      const h = t.y + 0.34
      return [t.x, t.y - h / 2, t.z, 0.9995, h, 0.9995, t.color]
    })
    // Near chunks use the KoH hex model for land; water and non-US land keep the simple prism.
    const fine = new T.Group()
    root.add(fine)
    instances(fine, grass.geometry, white, data.tiles.filter(t => t.native),
      t => [t.x, t.y, t.z, 0.8660254, t.y + 0.34, 0.8660254, t.color])
    instances(fine, prism, white, data.tiles.filter(t => !t.native), t => {
      const h = t.y + 0.34
      return [t.x, t.y - h / 2, t.z, 0.9995, h, 0.9995, t.color]
    })
    const cities = new T.Group(), cityDetails = new T.Group(), cityModels = new T.Group()
    const resources = new T.Group(), resourceDetails = new T.Group(), transport = new T.Group()
    const features = new T.Group()
    root.add(features)
    features.add(cities, cityDetails, cityModels, resources, resourceDetails, transport)
    const cityPin = c => [c.x, c.y + 0.18, c.z, 0.35, 0.36, 0.35, '#ffdd91']
    instances(cities, pin, white, data.cities.filter(major), cityPin)
    instances(cityDetails, pin, white, data.cities.filter(c => !major(c)),
      c => [c.x, c.y + 0.1, c.z, 0.18, 0.2, 0.18, '#ffe2a0'])
    instances(cityModels, town.geometry, town.material, data.cities,
      c => [c.x, c.y + 0.025, c.z, major(c) ? 0.78 : 0.42, major(c) ? 0.78 : 0.42, major(c) ? 0.78 : 0.42])
    instances(resources, gem, white, data.resources,
      s => [s.x, s.y + 0.23, s.z, 0.13, 0.27, 0.13, s.color])
    instances(resourceDetails, mine.geometry, mine.material, data.resources.filter(s => s.category === 'mineral'),
      s => [s.x, s.y, s.z, 0.44, 0.44, 0.44])
    for (const [key, tint] of [['roads', '#e0c098'], ['rail', '#aabcc0']]) {
      const points = []
      for (const { a, b, tier } of data[key]) {
        if (tier > 0 && key === 'rail') continue
        // Follow each tile top up to the edge, connecting across the elevation step.
        const x = (a.x + b.x) / 2, z = (a.z + b.z) / 2
        const p = [x, a.y + 0.07, z], q = [x, b.y + 0.07, z]
        points.push(...point(a, 0.07), ...p, ...p, ...q, ...q, ...point(b, 0.07))
      }
      lines(transport, points, tint, key === 'roads' ? 0.54 : 0.35)
    }
    return { root, coarse, fine, cities, cityDetails, cityModels, resources, resourceDetails, transport }
  })

  const freight = new T.Group()
  const arcs = []
  for (const { a, b } of world.flows) {
    const height = Math.min(7, Math.hypot(a.x - b.x, a.z - b.z) * 0.14)
    const at = t => [T.MathUtils.lerp(a.x, b.x, t),
      T.MathUtils.lerp(a.y, b.y, t) + 0.25 + height * Math.sin(t * Math.PI),
      T.MathUtils.lerp(a.z, b.z, t)]
    for (let j = 0; j < 22; j++) arcs.push(...at(j / 22), ...at((j + 0.73) / 22))
  }
  lines(freight, arcs, '#ffb86d', 0.75)
  scene.add(freight)

  // Fine geometry and feature batches are independently frustum-culled by Three.
  function update(pixels, layers) {
    const lod = detailLevel(pixels)
    freight.visible = layers.routes
    for (const c of chunks) {
      c.coarse.visible = lod !== 2
      c.fine.visible = lod === 2
      c.cities.visible = layers.cities && lod !== 2
      c.cityDetails.visible = layers.cities && lod === 1
      c.cityModels.visible = layers.cities && lod === 2
      c.resources.visible = layers.resources && lod >= 1
      c.resourceDetails.visible = layers.resources && lod === 2
      c.transport.visible = layers.routes && lod >= 1
    }
    return lod
  }
  return { scene, update }
}
