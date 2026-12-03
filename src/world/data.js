// simgrammar: real-world-data-feeds. Presentation adapter only; no simulation.
export const CHUNK_SIZE = 24
const finite = Number.isFinite

export async function loadWorld(base) {
  const files = ['world', 'cities', 'resources', 'trade', 'infrastructure']
  const inputs = await Promise.all(files.map(async name => {
    const response = await fetch(new URL(name + '.json', base))
    if (!response.ok) throw new Error(name + ': HTTP ' + response.status)
    return response.json()
  }))
  return adaptUsaciv(...inputs)
}

// usaciv built v2: odd-r pointy hexes in projected map km (x right, y down).
// The view works in hex radii and maps source y onto +z.
export function adaptUsaciv(world, cities, resources, trade, infra) {
  const { grid, water, owner, elev, relief, cover, tables } = world
  const { radius, cols, rows } = grid ?? {}
  const size = cols * rows
  if (world.version !== 2 || !finite(radius) || radius <= 0 ||
      !Number.isInteger(cols) || cols <= 0 || !Number.isInteger(rows) || rows <= 0 ||
      [water, owner, elev, relief, cover].some(a => !Array.isArray(a) || a.length !== size)) {
    throw new Error('Expected usaciv v2 world.json with complete odd-r tile arrays')
  }

  const coverById = new Map(tables.cover.map(type => [type.id, type]))
  const cx = Math.sqrt(3) * (cols - 0.5) / 2
  const cz = 1.5 * (rows - 1) / 2
  const chunks = new Map()
  const tiles = water.map((wet, i) => {
    const r = Math.floor(i / cols), c = i % cols
    const land = wet === 0
    const native = land && owner[i] >= 0
    const coverType = coverById.get(cover[i])
    const tile = {
      x: Math.sqrt(3) * (c + 0.5 * (r % 2)) - cx,
      z: 1.5 * r - cz,
      y: land ? 0.12 + Math.max(0, elev[i]) / 2300 : -0.06,
      land, native, relief: relief[i],
      color: land ? native ? coverType?.color ?? '#a7ac78' : '#586a63'
        : wet === 3 ? '#337c93' : wet === 2 ? '#245b75' : '#19435a',
    }
    const key = Math.floor(c / CHUNK_SIZE) + ':' + Math.floor(r / CHUNK_SIZE)
    if (!chunks.has(key)) chunks.set(key, { tiles: [], cities: [], resources: [], roads: [], rail: [] })
    tile.chunk = chunks.get(key)
    tile.chunk.tiles.push(tile)
    return tile
  })
  const locate = ({ x, y, cell }) => {
    const tile = tiles[cell]
    if (!tile) return null
    return { x: finite(x) ? x / radius - cx : tile.x, y: tile.y,
      z: finite(y) ? y / radius - cz : tile.z, chunk: tile.chunk }
  }
  const collect = (list, key, attrs) => list.flatMap(item => {
    const point = locate(item)
    if (!point) return []
    const { chunk, ...position } = point
    const feature = { ...position, ...attrs(item) }
    chunk[key].push(feature)
    return [feature]
  })

  const types = new Map(resources.types.map(type => [type.id, type]))
  const places = collect(cities, 'cities', c => ({ name: c.name, population: c.population ?? 0 }))
  const sites = collect(resources.items, 'resources', s => ({
    category: types.get(s.type)?.category, color: types.get(s.type)?.color ?? '#ffb358',
  }))
  for (const key of ['roads', 'rail']) {
    for (const [a, b, tier] of infra[key]) {
      if (tiles[a] && tiles[b]) tiles[a].chunk[key].push({ a: tiles[a], b: tiles[b], tier })
    }
  }
  const zones = new Map(trade.zones.map(z => [z.id, z.anchor]))
  const flows = trade.routes.flatMap(route => {
    const a = locate(zones.get(route.a) ?? {})
    const b = locate(zones.get(route.b) ?? {})
    return a && b ? [{ a, b }] : []
  })
  const extent = tiles.filter(t => t.native)
  const bounds = (extent.length ? extent : tiles).reduce((b, t) => ({
    minX: Math.min(b.minX, t.x - 1), maxX: Math.max(b.maxX, t.x + 1),
    minZ: Math.min(b.minZ, t.z - 1), maxZ: Math.max(b.maxZ, t.z + 1),
  }), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity })
  return { chunks: [...chunks.values()], places, sites, flows, bounds, tileCount: size }
}

export function detailLevel(pixelsPerRadius) {
  return pixelsPerRadius >= 19 ? 2 : pixelsPerRadius >= 8 ? 1 : 0
}
