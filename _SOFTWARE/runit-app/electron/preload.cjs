// The page's side of the board chooser (main.mjs): `window.runitDesktop`, read by src/app/desktop.ts. A sandboxed preload is CommonJS.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('runitDesktop', {
  want: (id) => ipcRenderer.send('ble:want', id ?? null),
  select: (id) => ipcRenderer.send('ble:select', id ?? ''),
  gesture: () => ipcRenderer.invoke('ble:gesture'),
  getZoom: () => ipcRenderer.invoke('zoom:get'),
  setZoom: (factor) => ipcRenderer.send('zoom:set', factor),
  onZoom: (handler) => {
    const listener = (_event, factor) => handler(factor)
    ipcRenderer.on('zoom:changed', listener)
    return () => ipcRenderer.removeListener('zoom:changed', listener)
  },
  onLeaving: (handler) => {
    const listener = () => Promise.resolve(handler()).finally(() => ipcRenderer.send('app:left'))
    ipcRenderer.on('app:leaving', listener)
    return () => ipcRenderer.removeListener('app:leaving', listener)
  },
  onDevices: (handler) => {
    const listener = (_event, devices) => handler(devices)
    ipcRenderer.on('ble:devices', listener)
    return () => ipcRenderer.removeListener('ble:devices', listener)
  },
  mqtt: {
    connect: (host, port) => ipcRenderer.invoke('mqtt:connect', host, port),
    write: (id, data) => ipcRenderer.invoke('mqtt:write', id, data),
    close: (id) => ipcRenderer.send('mqtt:close', id),
    onData: (handler) => {
      const listener = (_event, id, data) => handler(id, data)
      ipcRenderer.on('mqtt:data', listener)
      return () => ipcRenderer.removeListener('mqtt:data', listener)
    },
    onClosed: (handler) => {
      const listener = (_event, id) => handler(id)
      ipcRenderer.on('mqtt:closed', listener)
      return () => ipcRenderer.removeListener('mqtt:closed', listener)
    },
    onError: (handler) => {
      const listener = (_event, id, message) => handler(id, message)
      ipcRenderer.on('mqtt:error', listener)
      return () => ipcRenderer.removeListener('mqtt:error', listener)
    },
  },
})
