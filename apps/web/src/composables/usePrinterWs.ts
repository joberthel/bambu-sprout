import { onBeforeUnmount, onMounted, ref } from 'vue'

export interface AmsTrayState {
  id: string
  trayType?: string
  traySubBrands?: string
  trayColor?: string
  cols?: string[]
  remain?: number
  nozzleTempMin?: number
  nozzleTempMax?: number
  dryingTemp?: number
  dryingTime?: number
}

export interface AmsUnitState {
  id: string
  humidity?: number
  humidityRaw?: number
  temp?: number
  dryTimeMinutes?: number
  trays: AmsTrayState[]
}

export type HmsSeverity = 'info' | 'warning' | 'error' | 'fatal'

export interface HmsAlert {
  id: string
  attr?: number
  code?: number
  severity: HmsSeverity
  message: string
  wikiUrl: string
}

export interface ServerMeta {
  readOnly: boolean
  mock: boolean
}

export interface StoragePoolState {
  available: boolean
  freeKb: number
  totalKb: number
}

export interface PrinterStorageState {
  internal: StoragePoolState
  usb: StoragePoolState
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
  stageLabel: string
  chamberLightOn: boolean
  jobName: string
  nozzleType: string
  nozzleDiameter: string
  wifiSignal: string
  hms: HmsAlert[]
  ams: AmsUnitState[]
  activeTrayId: string | null
  externalSpool: AmsTrayState | null
  storage: PrinterStorageState
}

interface WsStateMessage {
  type?: string
  data?: PrinterTelemetry
  meta?: Partial<ServerMeta>
}

interface HealthResponse {
  readOnly?: unknown
  mock?: unknown
}

const INITIAL_RECONNECT_DELAY_MS = 1000
const MAX_RECONNECT_DELAY_MS = 15_000

const initialStorage: PrinterStorageState = {
  internal: {
    available: false,
    freeKb: 0,
    totalKb: 0,
  },
  usb: {
    available: false,
    freeKb: 0,
    totalKb: 0,
  },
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
  stageCurrent: -1,
  stageLabel: 'Idle',
  chamberLightOn: false,
  jobName: '',
  nozzleType: '',
  nozzleDiameter: '',
  wifiSignal: '',
  hms: [],
  ams: [],
  activeTrayId: null,
  externalSpool: null,
  storage: {
    internal: { ...initialStorage.internal },
    usb: { ...initialStorage.usb },
  },
}

function normalizeStoragePool(raw: unknown): StoragePoolState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ...initialStorage.internal }
  const record = raw as Partial<StoragePoolState>
  const freeKb = typeof record.freeKb === 'number' && Number.isFinite(record.freeKb) && record.freeKb >= 0
    ? record.freeKb
    : 0
  const totalKb = typeof record.totalKb === 'number' && Number.isFinite(record.totalKb) && record.totalKb >= 0
    ? record.totalKb
    : 0
  return {
    available: Boolean(record.available),
    freeKb,
    totalKb,
  }
}

function normalizeStorage(raw: unknown): PrinterStorageState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      internal: { ...initialStorage.internal },
      usb: { ...initialStorage.usb },
    }
  }
  const record = raw as Partial<PrinterStorageState>
  return {
    internal: normalizeStoragePool(record.internal),
    usb: normalizeStoragePool(record.usb),
  }
}

export function usePrinterWs() {
  const telemetry = ref<PrinterTelemetry>({ ...initialTelemetry })
  const wsConnected = ref(false)
  const reconnecting = ref(false)
  const serverMeta = ref<ServerMeta>({ readOnly: false, mock: false })

  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS
  let healthAbortController: AbortController | null = null
  let disposed = false

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function applyMeta(meta: Partial<ServerMeta> | undefined): void {
    if (!meta)
      return
    if (typeof meta.readOnly === 'boolean' && typeof meta.mock === 'boolean') {
      serverMeta.value = {
        readOnly: meta.readOnly,
        mock: meta.mock,
      }
    }
  }

  // Behind Cloudflare Access an expired session makes /api/* redirect to the
  // login page. The service worker would keep serving the cached shell, so we
  // unregister it and reload to let the browser navigate to the login screen.
  async function recoverFromExpiredAuth(): Promise<void> {
    const key = 'auth-recovery-at'
    const last = Number(sessionStorage.getItem(key) ?? 0)
    if (Date.now() - last < 30_000)
      return
    sessionStorage.setItem(key, String(Date.now()))
    try {
      const regs = await navigator.serviceWorker?.getRegistrations() ?? []
      await Promise.all(regs.map(r => r.unregister()))
    }
    catch {}
    window.location.reload()
  }

  async function fetchServerMeta(): Promise<void> {
    if (disposed)
      return
    healthAbortController = new AbortController()
    try {
      const response = await fetch('/api/health', {
        signal: healthAbortController.signal,
        redirect: 'manual',
        cache: 'no-store',
      })
      if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
        void recoverFromExpiredAuth()
        return
      }
      if (disposed || !response.ok)
        return
      const data = await response.json() as HealthResponse
      if (disposed)
        return
      if (typeof data.readOnly === 'boolean' && typeof data.mock === 'boolean') {
        serverMeta.value = {
          readOnly: data.readOnly,
          mock: data.mock,
        }
      }
    }
    catch {
      // Ignore network/abort errors; WebSocket handshake also provides metadata
    }
  }

  function scheduleReconnect(): void {
    if (disposed || reconnectTimer !== null)
      return
    reconnecting.value = true
    const delay = reconnectDelayMs
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  function connect(): void {
    if (disposed)
      return
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING))
      return

    clearReconnectTimer()

    const protocol = window.location.protocol === 'https:'
      ? 'wss:'
      : 'ws:'
    const currentSocket = new WebSocket(`${protocol}//${window.location.host}/ws`)
    socket = currentSocket

    currentSocket.addEventListener('open', () => {
      if (disposed || socket !== currentSocket)
        return
      wsConnected.value = true
      reconnecting.value = false
      reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS
    })

    currentSocket.addEventListener('message', (event) => {
      if (disposed || socket !== currentSocket)
        return
      try {
        const message = JSON.parse(String(event.data)) as WsStateMessage
        if (message.type === 'state' && message.data) {
          telemetry.value = {
            ...initialTelemetry,
            ...message.data,
            hms: Array.isArray(message.data.hms)
              ? message.data.hms
              : [],
            ams: Array.isArray(message.data.ams)
              ? message.data.ams
              : [],
            activeTrayId: typeof message.data.activeTrayId === 'string'
              ? message.data.activeTrayId
              : null,
            externalSpool: message.data.externalSpool && typeof message.data.externalSpool === 'object' && !Array.isArray(message.data.externalSpool)
              ? message.data.externalSpool
              : null,
            storage: normalizeStorage(message.data.storage),
          }
        }
        applyMeta(message.meta)
      }
      catch {
        // Ignore malformed payloads
      }
    })

    currentSocket.addEventListener('close', () => {
      if (socket !== currentSocket)
        return
      wsConnected.value = false
      socket = null
      if (!disposed) {
        void fetchServerMeta()
        scheduleReconnect()
      }
    })
  }

  function reconnectNow(): void {
    if (disposed)
      return
    if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      clearReconnectTimer()
      reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS
      reconnecting.value = true
      connect()
    }
  }

  function handleVisibilityChange(): void {
    if (document.visibilityState !== 'visible')
      return
    reconnectNow()
  }

  function handleOnline(): void {
    reconnectNow()
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('online', handleOnline)
    void fetchServerMeta()
    connect()
  })

  onBeforeUnmount(() => {
    disposed = true
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    window.removeEventListener('online', handleOnline)
    clearReconnectTimer()
    healthAbortController?.abort()
    socket?.close()
    socket = null
  })

  return {
    telemetry,
    wsConnected,
    reconnecting,
    serverMeta,
  }
}
