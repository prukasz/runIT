import { describe, expect, it } from 'vitest'
import { AudioWaveform, Battery, Cog, Cpu, Fan, FlaskConical, Gauge, Monitor, Network, RotateCw, SquareTerminal, ToggleLeft, Usb, Waves, Zap, Activity } from 'lucide-react'
import { bundledServiceCatalog } from '../../src/backend'
import { deviceIcon } from '../../src/ui/components/DeviceTile/DeviceTile'

/* Each device type's icon tells what it is, by its tags: the ESP's GPIO is a chip, not a PWM wave. */
const EXPECTED: Readonly<Record<string, unknown>> = {
  esp32s3_gpio: Cpu, esp32_gpio: Cpu, esp32s3_i2c: Network, esp32s3_spi: Network, esp32s3_uart: SquareTerminal,
  tca6424a: ToggleLeft, pca9685: Activity, ads7128: AudioWaveform, dac53202: Waves,
  ina3221: Gauge, tps55289: Zap, ap33772s: Usb, power_mux: Battery,
  drv8962: Cog, dc_motor: Fan, servo: RotateCw, spi_lcd: Monitor, testdev: FlaskConical,
}

describe('device icons', () => {
  it('give each device type its own kind of icon', () => {
    const catalog = bundledServiceCatalog()
    for (const [id, icon] of Object.entries(EXPECTED)) expect([id, deviceIcon(catalog.devices.get(id)?.tags)]).toEqual([id, icon])
  })
})
