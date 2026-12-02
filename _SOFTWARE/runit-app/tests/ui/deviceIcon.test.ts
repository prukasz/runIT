import { describe, expect, it } from 'vitest'
import { AudioWaveform, Battery, Cog, Fan, FlaskConical, Gauge, Microchip, Monitor, RotateCw, SquareTerminal, ToggleLeft, Usb, Waves, Zap, Activity } from 'lucide-react'
import { bundledServiceCatalog } from '../../src/backend'
import { deviceIcon } from '../../src/ui/components/DeviceTile/DeviceTile'
import { I2cIcon, SpiIcon } from '../../src/ui/components/DeviceTile/busIcons'

/* Each device type's icon tells what it is, by its tags: the ESP's GPIO is a chip, not a PWM wave; a bus is its name, a chip on it is not the bus. */
const EXPECTED: Readonly<Record<string, unknown>> = {
  esp32s3_gpio: Microchip, esp32_gpio: Microchip, esp32s3_i2c: I2cIcon, esp32_i2c: I2cIcon, esp32s3_spi: SpiIcon, esp32s3_uart: SquareTerminal,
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
