import { Badge, ToggleChip } from '@ui/components'
import { addressText } from './i2cScan'

/**
 * What a bus scan found: how many, and each address with the name of the device the board keeps there, when it knows one.
 * `onPick`: each address is a toggleable chip that puts it into the I2C transfer tool.
 */
export function I2cScanResult({ addresses, nameAt, selected, onPick }: {
  addresses: readonly number[]
  nameAt: (address: number) => string | undefined
  selected?: number
  onPick?: (address: number) => void
}) {
  if (addresses.length === 0) return <p className="devices-answer">Nothing answered on this bus.</p>
  return (
    <div className="devices-answer" role="status">
      <p className="devices-scan-count">{addresses.length === 1 ? '1 device answered' : `${addresses.length} devices answered`}</p>
      <ul className="devices-scan-list">
        {addresses.map((address) => {
          const name = nameAt(address)
          return (
            <li key={address}>
              {onPick
                ? (
                  <ToggleChip selected={selected === address} title={name ? `${addressText(address)} · ${name} (claimed by driver)` : `${addressText(address)} · unclaimed (ready for raw transfer)`} onClick={() => onPick(address)}>
                    <span className="i2c-chip-addr">{addressText(address)}</span>
                    <span className={name ? 'i2c-chip-name' : 'devices-scan-unknown'}>{name ?? 'free'}</span>
                  </ToggleChip>
                )
                : (
                  <>
                    <Badge tone={name ? 'success' : 'neutral'} size="compact">{addressText(address)}</Badge>
                    <span className={name ? undefined : 'devices-scan-unknown'}>{name ?? 'unknown'}</span>
                  </>
                )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
