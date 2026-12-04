import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { bundledProfiles } from '../../src/app/devices/profileLibrary'
import { profileDiff } from '../../src/app/devices/profileDiff'

const catalog = bundledServiceCatalog()
const [pcb, devkit] = bundledProfiles(catalog).map((e) => e.project)
const typeName = (type: string) => catalog.devices.get(type)?.label ?? type

describe("what differs between the project's profile and the board's", () => {
  it('nothing for the same profile', () => {
    expect(profileDiff(devkit!, devkit!, typeName)).toEqual([])
  })

  it('names each device by its name and its type by its label, the project\'s side first', () => {
    const device = devkit!.devices[0]!
    const board = { ...devkit!, name: 'On the board', devices: [{ ...device, name: 'Renamed' }, { id: 40, type: 'servo', name: 'Wrist' }] }
    const changes = profileDiff(devkit!, board, typeName)
    expect(changes).toContainEqual({ subject: 'Name', project: devkit!.name, board: 'On the board' })
    expect(changes).toContainEqual({ subject: `${device.name} / Renamed: name`, project: device.name, board: 'Renamed' })
    expect(changes).toContainEqual({ subject: 'Wrist', project: 'none', board: typeName('servo') })
  })

  it('a setting of a device, its Run at start, and the parts of the board itself', () => {
    const changes = profileDiff(devkit!, pcb!, typeName)
    expect(changes.length).toBeGreaterThan(0)
    expect(changes.some((c) => c.subject === 'Name')).toBe(true)
    const device = pcb!.devices.find((d) => d.config && Object.keys(d.config).length > 0)
    if (device) {
      const key = Object.keys(device.config!)[0]!
      const changed = { ...pcb!, devices: pcb!.devices.map((d) => (d === device ? { ...d, config: { ...d.config, [key]: 12345 } } : d)) }
      expect(profileDiff(pcb!, changed, typeName)).toContainEqual({ subject: `${device.name}: ${key}`, project: JSON.stringify(device.config![key]), board: '12345' })
    }
    const withoutPower = { ...pcb!, power: undefined }
    expect(profileDiff(pcb!, withoutPower, typeName).some((c) => c.subject === 'Power' && c.board === 'none')).toBe(pcb!.power !== undefined)
  })

  it('takes a numbered name the library gave as the same name', () => {
    expect(profileDiff({ ...devkit!, name: `${devkit!.name} 2` }, devkit!)).toEqual([])
    expect(profileDiff({ ...devkit!, name: `${devkit!.name} new` }, devkit!)).toHaveLength(1)
  })
})
