/**
 * Low-latency live playback via go2rtc's MSE websocket (relayed by `/api/camera/ws`).
 * Unlike a progressive MP4 `<video src>`, we control the buffer and keep playback at the live edge.
 */

type AnyMediaSource = MediaSource

interface MediaSourceCtor {
  new (): AnyMediaSource
  isTypeSupported: (type: string) => boolean
}

const CODEC_CANDIDATES = [
  'avc1.640029',
  'avc1.64002A',
  'avc1.640033',
  'avc1.4D4028',
  'avc1.42E01E',
  'hvc1.1.6.L153.B0',
  'mp4a.40.2',
  'mp4a.40.5',
  'flac',
  'opus',
]

const MAX_QUEUED_SEGMENTS = 200
const KEEP_BEHIND_SECONDS = 4
const SEEK_LAG_SECONDS = 2
const SEEK_TARGET_LAG_SECONDS = 0.4
const SPEEDUP_LAG_SECONDS = 1
const SPEEDUP_RATE = 1.1

export interface MseStreamHandle {
  close: () => void
}

export interface MseStreamCallbacks {
  /** Called once if the stream died (socket closed, unsupported codec, decode failure). */
  onFailure: () => void
}

function getMediaSourceCtor(): MediaSourceCtor | undefined {
  const w = window as unknown as {
    ManagedMediaSource?: MediaSourceCtor
    MediaSource?: MediaSourceCtor
  }
  return w.ManagedMediaSource ?? w.MediaSource
}

export function isMseSupported(): boolean {
  return typeof window !== 'undefined'
    && typeof WebSocket !== 'undefined'
    && getMediaSourceCtor() !== undefined
}

export function startMseStream(
  video: HTMLVideoElement,
  callbacks: MseStreamCallbacks,
): MseStreamHandle {
  const Ctor = getMediaSourceCtor()!
  const mediaSource = new Ctor()
  const objectUrl = URL.createObjectURL(mediaSource)
  const queue: ArrayBuffer[] = []
  let sourceBuffer: SourceBuffer | null = null
  let socket: WebSocket | null = null
  let closed = false

  function fail(): void {
    if (closed)
      return
    close()
    callbacks.onFailure()
  }

  function trimAndSync(): void {
    if (!sourceBuffer || video.buffered.length === 0)
      return
    const liveEdge = video.buffered.end(video.buffered.length - 1)
    const lag = liveEdge - video.currentTime

    if (lag > SEEK_LAG_SECONDS) {
      video.currentTime = liveEdge - SEEK_TARGET_LAG_SECONDS
    }
    else {
      video.playbackRate = lag > SPEEDUP_LAG_SECONDS
        ? SPEEDUP_RATE
        : 1
    }

    const start = video.buffered.start(0)
    if (!sourceBuffer.updating && video.currentTime - start > KEEP_BEHIND_SECONDS) {
      try {
        sourceBuffer.remove(start, video.currentTime - KEEP_BEHIND_SECONDS)
      }
      catch {}
    }
  }

  function pump(): void {
    if (closed || !sourceBuffer || sourceBuffer.updating)
      return
    const next = queue.shift()
    if (!next)
      return
    try {
      sourceBuffer.appendBuffer(next)
    }
    catch {
      fail()
    }
  }

  function onSourceBufferUpdateEnd(): void {
    trimAndSync()
    pump()
  }

  function handleControlMessage(raw: string): void {
    let message: { type?: string, value?: string }
    try {
      message = JSON.parse(raw)
    }
    catch {
      return
    }

    if (message.type === 'error') {
      fail()
      return
    }
    if (message.type !== 'mse' || typeof message.value !== 'string' || sourceBuffer)
      return

    try {
      sourceBuffer = mediaSource.addSourceBuffer(message.value)
      sourceBuffer.mode = 'segments'
      sourceBuffer.addEventListener('updateend', onSourceBufferUpdateEnd)
      sourceBuffer.addEventListener('error', fail)
      pump()
    }
    catch {
      fail()
    }
  }

  function connect(): void {
    if (closed)
      return
    const protocol = window.location.protocol === 'https:'
      ? 'wss:'
      : 'ws:'
    socket = new WebSocket(`${protocol}//${window.location.host}/api/camera/ws`)
    socket.binaryType = 'arraybuffer'

    socket.addEventListener('open', () => {
      const codecs = CODEC_CANDIDATES.filter(codec =>
        Ctor.isTypeSupported(`video/mp4; codecs="${codec}"`),
      )
      socket?.send(JSON.stringify({
        type: 'mse',
        value: codecs.join(','),
      }))
    })
    socket.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        handleControlMessage(event.data)
        return
      }
      if (queue.length >= MAX_QUEUED_SEGMENTS) {
        fail()
        return
      }
      queue.push(event.data as ArrayBuffer)
      pump()
    })
    socket.addEventListener('close', fail)
    socket.addEventListener('error', fail)
  }

  function close(): void {
    if (closed)
      return
    closed = true
    queue.length = 0
    const current = socket
    socket = null
    if (current) {
      current.close()
    }
    URL.revokeObjectURL(objectUrl)
  }

  mediaSource.addEventListener('sourceopen', connect, { once: true })
  video.disableRemotePlayback = true
  video.src = objectUrl
  video.play().catch(() => undefined)

  return { close }
}
