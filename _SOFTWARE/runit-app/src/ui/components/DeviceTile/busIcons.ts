import { createLucideIcon } from 'lucide-react'

/*
 * Icons lucide does not have, drawn the way it draws (24 × 24, 2 px lines, round ends): the chip's buses by their names.
 */

/** "I2C" in lines. */
export const I2cIcon = createLucideIcon('i2c-bus', [
  ['path', { d: 'M4 7v10', key: 'i' }],
  ['path', { d: 'M7.5 9.5a2.5 2.5 0 0 1 5 0c0 2.5-5 4.5-5 7.5h5', key: 'two' }],
  ['path', { d: 'M21 9a3.5 4 0 1 0 0 6', key: 'c' }],
])

/** "SPI" in lines. */
export const SpiIcon = createLucideIcon('spi-bus', [
  ['path', { d: 'M8 8.5C7 6.5 2.5 6.7 2.5 9.5c0 3 5.5 2 5.5 5 0 2.8-4.7 3-5.5.8', key: 's' }],
  ['path', { d: 'M11 17V7h3a2.5 2.5 0 0 1 0 5h-3', key: 'p' }],
  ['path', { d: 'M19 7h3M20.5 7v10M19 17h3', key: 'i' }],
])
