import { Activity, AudioWaveform, Battery, CircuitBoard, Cog, Cpu, Fan, FlaskConical, Gauge, Monitor, Network, RotateCw, SquareTerminal, ToggleLeft, Usb, Waves, Zap } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import './DeviceTile.css'

/*
 * A square for a device (or another thing a row or a pill stands for: a block, a variable). A device's icon comes from its
 * descriptor's tags, so a new driver gets a fitting one without the app naming it.
 */

/** The first tag of the list a type has picks its icon: the most telling tags first (a chip's own GPIO has `pwm` too). */
const BY_TAG: readonly (readonly [string, LucideIcon])[] = [
  ['test', FlaskConical],     // a virtual test device
  ['display', Monitor],       // a screen
  ['usb-c', Usb],             // a USB-PD sink
  ['serial', SquareTerminal], // the chip's UART
  ['bus', Network],           // the chip's I2C, SPI
  ['soc', Cpu],               // the chip's own GPIO
  ['monitor', Gauge],         // a power monitor
  ['regulator', Zap],         // a converter
  ['supply', Battery],        // a power path, a mux
  ['power', Zap],
  ['h-bridge', Cog],          // a motor driver
  ['dc', Fan],                // a DC motor
  ['led', Activity],          // a PWM driver
  ['servo', RotateCw],        // a servo
  ['pwm', Activity],
  ['motor', Cog],
  ['adc', AudioWaveform],     // an ADC
  ['dac', Waves],             // a DAC
  ['gpio', ToggleLeft],       // an expander
]

/** The icon of a device type by its tags (`CatalogEntry.tags`). */
export const deviceIcon = (tags: readonly string[] = []): LucideIcon => BY_TAG.find(([tag]) => tags.includes(tag))?.[1] ?? CircuitBoard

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
