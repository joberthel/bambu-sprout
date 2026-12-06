import { onBeforeUnmount, onMounted, ref } from 'vue'

export interface AmsTrayState {
  id: string
  trayType?: string
  trayColor?: string
  remain?: number
}

export interface AmsUnitState {
  id: string
  humidity?: string
  temp?: string
  trays: AmsTrayState[]
}

export interface HmsAlert {
  id: string
  severity: 'info' | 'warning' | 'error' | 'fatal'
  message: string
}

export interface PrinterTelemetry {
  connected: boolean
  updatedAt: string | null
  gcodeState: string
  progressPercent: number
  remainingMinutes: number
  layerNum: number
  totalLayerNum: number
  nozzleTemp: number
  nozzleTargetTemp: number
  bedTemp: number
  bedTargetTemp: number
  chamberTemp: number
  coolingFanSpeed: number
  auxFanSpeed: number
  chamberFanSpeed: number
  speedLevel: 1 | 2 | 3 | 4
  stageCurrent: number
  hms: HmsAlert[]
  ams: AmsUnitState[]
}

const initialTelemetry: PrinterTelemetry = {
  connected: false,
  updatedAt: null,
  gcodeState: 'UNKNOWN',
  progressPercent: 0,
  remainingMinutes: 0,
  layerNum: 0,
  totalLayerNum: 0,
  nozzleTemp: 0,
  nozzleTargetTemp: 0,
  bedTemp: 0,
  bedTargetTemp: 0,
  chamberTemp: 0,
  coolingFanSpeed: 0,
  auxFanSpeed: 0,
  chamberFanSpeed: 0,
  speedLevel: 2,
  stageCurrent: 0,
  hms: [],
  ams: [],
}

export function usePrinterWs() {
  const telemetry = ref<PrinterTelemetry>({ ...initialTelemetry })
  const wsConnected = ref(false)

  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  function connect(): void {
    if (disposed)
      return

    const protocol = window.location.protocol === 'https:'
      ? 'wss:'
      : 'ws:'
    socket = new WebSocket(`${protocol}//${window.location.host}/ws`)

    socket.addEventListener('open', () => {
      wsConnected.value = true
    })

    socket.addEventListener('message', (event) => {
      try {
        const message = JSON.parse(String(event.data)) as { type?: string, data?: PrinterTelemetry }
        if (message.type === 'state' && message.data)
          telemetry.value = message.data
      }
      catch {
        // Ignore malformed payloads
      }
    })

    socket.addEventListener('close', () => {
      wsConnected.value = false
      if (!disposed) {
        reconnectTimer = setTimeout(connect, 3000)
      }
    })
  }

  onMounted(connect)

  onBeforeUnmount(() => {
    disposed = true
    if (reconnectTimer)
      clearTimeout(reconnectTimer)
    socket?.close()
  })

  return {
    telemetry,
    wsConnected,
  }
}
