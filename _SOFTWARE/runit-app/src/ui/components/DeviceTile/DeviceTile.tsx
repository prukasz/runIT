import { Activity, AudioWaveform, Battery, CircuitBoard, Cog, Fan, FlaskConical, Gauge, Microchip, Monitor, RotateCw, SquareTerminal, ToggleLeft, Usb, Waves, Zap } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { I2cIcon, SpiIcon } from './busIcons'
import './DeviceTile.css'

/*
 * A square for a device (or another thing a row or a pill stands for: a block, a variable). A device's icon comes from its
 * descriptor's tags, so a new driver gets a fitting one without the app naming it.
 */

/** The first entry whose tags a type all has picks its icon: the most telling first (a chip's own GPIO has `pwm` too, a chip on I2C `i2c`). */
const BY_TAGS: readonly (readonly [readonly string[], LucideIcon])[] = [
  [['test'], FlaskConical],     // a virtual test device
  [['display'], Monitor],       // a screen
  [['usb-c'], Usb],             // a USB-PD sink
  [['serial'], SquareTerminal], // the chip's UART
  [['bus', 'i2c'], I2cIcon],    // the chip's I2C
  [['bus', 'spi'], SpiIcon],    // the chip's SPI
  [['soc'], Microchip],         // the chip's own GPIO
  [['monitor'], Gauge],         // a power monitor
  [['regulator'], Zap],         // a converter
  [['supply'], Battery],        // a power path, a mux
  [['power'], Zap],
  [['h-bridge'], Cog],          // a motor driver
  [['dc'], Fan],                // a DC motor
  [['led'], Activity],          // a PWM driver
  [['servo'], RotateCw],        // a servo
  [['pwm'], Activity],
  [['motor'], Cog],
  [['adc'], AudioWaveform],     // an ADC
  [['dac'], Waves],             // a DAC
  [['gpio'], ToggleLeft],       // an expander
]

/** The icon of a device type by its tags (`CatalogEntry.tags`). */
export const deviceIcon = (tags: readonly string[] = []): LucideIcon => BY_TAGS.find(([all]) => all.every((tag) => tags.includes(tag)))?.[1] ?? CircuitBoard

export function DeviceTile({ tags, icon, size = 'medium', title }: {
  /** A device type's tags: they pick the icon. */
  tags?: readonly string[]
  /** An icon of its own (a block, a variable, a broken reference): wins over `tags`. */
  icon?: LucideIcon
  size?: 'small' | 'medium'
  title?: string
}) {
  const Icon = icon ?? deviceIcon(tags)
  return (
    <span className={`device-tile is-${size}`} title={title}>
      <Icon aria-hidden="true" />
    </span>
  )
}
