import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { adaptUsaciv, detailLevel } from '../../src/world/data.js'

const data = ['world', 'cities', 'resources', 'trade', 'infrastructure'].map(name =>
  JSON.parse(readFileSync(new URL('../../public/world-data/' + name + '.json', import.meta.url))))

describe('built world adapter', () => {
  it('keeps every source tile, city, site and FAF pair without simulating routes', () => {
    const world = adaptUsaciv(...data)
    expect(world.tileCount).toBe(10530)
    expect(world.chunks).toHaveLength(20)
    expect(world.chunks.flatMap(c => c.tiles)).toHaveLength(world.tileCount)
    expect(world.places).toHaveLength(data[1].length)
    expect(world.sites).toHaveLength(data[2].items.length)
    expect(world.flows).toHaveLength(40)
    expect(world.chunks.flatMap(c => c.roads)).toHaveLength(data[4].roads.length)
    expect(world.chunks.flatMap(c => c.rail)).toHaveLength(data[4].rail.length)
  })

  it('maps odd rows, point coordinates, and actual elevation consistently', () => {
    const world = adaptUsaciv(...data)
    const tiles = world.chunks[0].tiles
    expect(tiles[24].x - tiles[0].x).toBeCloseTo(Math.sqrt(3) / 2)
    expect(tiles[24].z - tiles[0].z).toBeCloseTo(1.5)
    const source = data[1][0]
    const city = world.places[0]
    expect(city.x).toBeCloseTo(source.x / 25 - Math.sqrt(3) * 116.5 / 2)
    expect(city.z).toBeCloseTo(source.y / 25 - 1.5 * 89 / 2)
    expect(city.y).toBeCloseTo(0.12 + data[0].elev[source.cell] / 2300)
  })

  it('rejects unknown versions and truncated grids', () => {
    expect(() => adaptUsaciv({ ...data[0], version: 1 }, ...data.slice(1))).toThrow(/v2/)
    expect(() => adaptUsaciv({ ...data[0], elev: [] }, ...data.slice(1))).toThrow(/v2/)
  })

  it('selects LOD at projected-size boundaries', () => {
    expect([5, 7.99, 8, 18.99, 19, 55].map(detailLevel)).toEqual([0, 0, 1, 1, 2, 2])
  })
})
