import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { MQTT_TOPIC_WIRE_SIZE } from '@backend'
import { ActionRow, Button, Card, CardStack, FormGrid, FormRow, PanelHeader, ScreenNote, Switch, TextField } from '@ui/components'
import type { MqttChannel } from '../project/projectFile'
import type { ProviderRegistry } from '../routing/providerRegistry'
import { FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER } from './gatt'
import { mqttChannelLabel } from './mqttChannels'
import { SourceBar } from './SettingsScreen'
import type { BoardSettingsState } from './useBoardSettings'

/*
 * Custom MQTT channels in Project -> Connections: each channel creates a `SYS_DATA_PROVIDER_TYPE_MQTT` provider
 * (backed by `sys_mqtt_link_open` / `sys_mqtt_link_close`) with a publish topic and/or subscribe topic filter.
 * Channels can be used for live routing in Connections and selected directly inside the `MQTT send` / `MQTT receive` VM blocks.
 */

const TOPIC_MAX_CHARS = MQTT_TOPIC_WIRE_SIZE - 1

export function MqttChannelsSection({ state, registry, onAfterApply }: {
  state: BoardSettingsState
  registry: ProviderRegistry
  /** Called after Apply finishes so Connections refreshes live provider cards. */
  onAfterApply?: () => Promise<void> | void
}) {
  const channels = state.mqttChannels()
  const live = state.live.mqttChannels ?? []
  const busy = state.busy !== undefined
  const freeProvider = () => registry.freeFrom(FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER) ?? FIRST_WAY_PROVIDER
  const set = (next: readonly MqttChannel[]) => state.changeMqttChannels(next)
  const update = (i: number, change: (ch: MqttChannel) => MqttChannel) =>
    set(channels.map((c, j) => (j === i ? change(c) : c)))

  const addChannel = () => {
    const id = freeProvider()
    const index = channels.length + 1
    set([...channels, { provider: id, pubTopic: `runit/custom/ch${index}/tx`, subTopic: `runit/custom/ch${index}/rx`, framed: false }])
  }

  return (
    <>
      <PanelHeader className="ui-page-section-head" title="MQTT channels">
        <Button size="sm" disabled={!state.connected || busy} title={state.connected ? 'Read active custom MQTT channels from the board' : 'Connect the board first'} onClick={() => state.readMqttChannels()}>
          <RefreshCw aria-hidden="true" />Read
        </Button>
      </PanelHeader>
      <CardStack>
        <Card
          title="Custom MQTT channels"
          help="Custom pub/sub MQTT channels backed by sys_mqtt. Apply creates them on the board immediately; toolbar Write saves them across restarts. Select these channels in MQTT send and MQTT receive blocks."
          actions={<SourceBar source={state.mqttChannelsSource()} differs={state.mqttChannelsDiffers()} kept connected={state.connected} busy={busy}
            onApply={() => state.applyMqttChannels(onAfterApply)} onDrop={() => state.dropMqttChannels()} />}
        >
          <ActionRow inline>
            <Button size="sm" onClick={addChannel}>
              <Plus aria-hidden="true" />Add channel
            </Button>
          </ActionRow>
          {channels.length === 0 && (
            <ScreenNote>
              No custom MQTT channels in this project yet. Add a channel to publish or receive messages from Code blocks or route MQTT topics in Connections.
            </ScreenNote>
          )}
        </Card>

        {channels.length === 0 && live.length > 0 && (
          <Card title="On board" help="Custom MQTT channels currently active on the board.">
            <ul className="settings-list">
              {live.map((c) => (
                <li key={c.provider}>
                  {registry.name(c.provider)}
                  {c.pubTopic ? <> · TX <code>{c.pubTopic}</code></> : null}
                  {c.subTopic ? <> · RX <code>{c.subTopic}</code></> : null}
                </li>
              ))}
            </ul>
          </Card>
        )}

        {channels.map((ch, i) => (
          <Card
            key={`${i}:${ch.provider}`}
            title={mqttChannelLabel(ch, { [String(ch.provider)]: state.providerName(ch.provider) })}
            actions={<Button size="sm" variant="danger" title="Remove this MQTT channel" onClick={() => set(channels.filter((_, j) => j !== i))}><Trash2 aria-hidden="true" />Remove</Button>}
          >
            <FormGrid>
              <FormRow label="Channel name" note="Project label used in Connections and inside MQTT send / receive blocks.">
                <TextField
                  aria-label="Channel name"
                  maxLength={32}
                  value={state.providerName(ch.provider)}
                  placeholder={registry.name(ch.provider)}
                  onChange={(event) => state.setProviderName(ch.provider, event.target.value)}
                />
              </FormRow>
              <FormRow label="Publish topic" note="MQTT topic this channel publishes to (leave empty for receive-only). Trailing /+ is allowed.">
                <TextField
                  aria-label="Publish topic"
                  maxLength={TOPIC_MAX_CHARS}
                  value={ch.pubTopic}
                  placeholder="e.g. sensors/temp"
                  onChange={(event) => update(i, (o) => ({ ...o, pubTopic: event.target.value }))}
                />
              </FormRow>
              <FormRow label="Subscribe topic" note="MQTT topic filter this channel subscribes to (leave empty for send-only). Supports + and # wildcards.">
                <TextField
                  aria-label="Subscribe topic"
                  maxLength={TOPIC_MAX_CHARS}
                  value={ch.subTopic}
                  placeholder="e.g. commands/+"
                  onChange={(event) => update(i, (o) => ({ ...o, subTopic: event.target.value }))}
                />
              </FormRow>
              <FormRow label="Framing" note="Off for raw text/bytes (recommended for VM blocks); on for framed runIT sessions.">
                <Switch label={ch.framed ? 'On' : 'Off'} checked={ch.framed} onChange={(framed) => update(i, (o) => ({ ...o, framed }))} />
              </FormRow>
            </FormGrid>
          </Card>
        ))}
      </CardStack>
    </>
  )
}
