import { computed, onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { i18n } from '../i18n'

export type PushMinSeverity = 'warning' | 'error' | 'fatal'

export interface PushPreferences {
  onPrintFinished: boolean
  onProblem: boolean
  minSeverity: PushMinSeverity
}

const PREFS_STORAGE_KEY = 'bambu-sprout:push-preferences'

const DEFAULT_PREFERENCES: PushPreferences = {
  onPrintFinished: true,
  onProblem: true,
  minSeverity: 'warning',
}

function loadStoredPreferences(): PushPreferences {
  if (typeof localStorage === 'undefined')
    return { ...DEFAULT_PREFERENCES }

  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY)
    if (!raw)
      return { ...DEFAULT_PREFERENCES }
    const parsed = JSON.parse(raw) as Partial<PushPreferences>
    return {
      onPrintFinished: typeof parsed.onPrintFinished === 'boolean'
        ? parsed.onPrintFinished
        : DEFAULT_PREFERENCES.onPrintFinished,
      onProblem: typeof parsed.onProblem === 'boolean'
        ? parsed.onProblem
        : DEFAULT_PREFERENCES.onProblem,
      minSeverity: parsed.minSeverity === 'warning' || parsed.minSeverity === 'error' || parsed.minSeverity === 'fatal'
        ? parsed.minSeverity
        : DEFAULT_PREFERENCES.minSeverity,
    }
  }
  catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

function saveStoredPreferences(prefs: PushPreferences): void {
  if (typeof localStorage === 'undefined')
    return
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs))
  }
  catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  const buffer = new ArrayBuffer(rawData.length)
  const outputArray = new Uint8Array(buffer)
  for (let i = 0; i < rawData.length; i += 1)
    outputArray[i] = rawData.charCodeAt(i)
  return outputArray
}

async function parseApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.json() as { error?: unknown }
    if (typeof data.error === 'string' && data.error.trim().length > 0)
      return data.error.trim()
  }
  catch {
    // Ignore non-JSON error body
  }
  return `${fallback} (${response.status})`
}

export function usePushNotifications() {
  const isBrowserSupported = typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window

  const permission = ref<NotificationPermission>(
    typeof Notification !== 'undefined'
      ? Notification.permission
      : 'default',
  )
  const swAvailable = ref(false)
  const isSubscribed = ref(false)
  const isBusy = ref(false)
  const isTesting = ref(false)
  const error = ref<string | null>(null)
  const preferences = ref<PushPreferences>(loadStoredPreferences())

  const isDenied = computed(() => permission.value === 'denied')

  async function getActiveRegistration(): Promise<ServiceWorkerRegistration | null> {
    if (!isBrowserSupported)
      return null
    const existing = await navigator.serviceWorker.getRegistration()
    if (!existing)
      return null
    return navigator.serviceWorker.ready
  }

  async function refreshStatus(): Promise<void> {
    if (!isBrowserSupported) {
      swAvailable.value = false
      isSubscribed.value = false
      return
    }

    permission.value = Notification.permission

    try {
      const registration = await getActiveRegistration()
      if (!registration) {
        swAvailable.value = false
        isSubscribed.value = false
        return
      }

      swAvailable.value = true
      const sub = await registration.pushManager.getSubscription()
      if (!sub) {
        isSubscribed.value = false
        return
      }

      isSubscribed.value = true
      const response = await fetch('/api/push/status', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      })

      if (response.ok) {
        const data = await response.json() as { subscribed: boolean, preferences: PushPreferences | null }
        if (data.subscribed && data.preferences) {
          preferences.value = data.preferences
          saveStoredPreferences(data.preferences)
        }
        else {
          // Subscription exists in browser but not on server (e.g. server reset); re-register
          await fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              subscription: sub.toJSON(),
              preferences: preferences.value,
            }),
          })
        }
      }
    }
    catch {
      // Keep UI usable even if status sync fails
    }
  }

  async function subscribe(): Promise<boolean> {
    if (!isBrowserSupported || isBusy.value)
      return false

    isBusy.value = true
    error.value = null

    try {
      const registration = await getActiveRegistration()
      if (!registration) {
        error.value = i18n.global.t('push.messages.swNotActive')
        toast.error(error.value)
        return false
      }

      const nextPermission = Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission
      permission.value = nextPermission

      if (nextPermission !== 'granted') {
        error.value = nextPermission === 'denied'
          ? i18n.global.t('push.messages.blocked')
          : i18n.global.t('push.messages.permissionDenied')
        toast.error(error.value)
        return false
      }

      const configRes = await fetch('/api/push/config')
      if (!configRes.ok)
        throw new Error(await parseApiError(configRes, i18n.global.t('push.messages.loadConfigFailed')))

      const config = await configRes.json() as { supported: boolean, publicKey?: string }
      if (!config.publicKey)
        throw new Error(i18n.global.t('push.messages.missingVapidKey'))

      let sub = await registration.pushManager.getSubscription()
      if (!sub) {
        sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(config.publicKey),
        })
      }

      const subRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          preferences: preferences.value,
        }),
      })

      if (!subRes.ok)
        throw new Error(await parseApiError(subRes, i18n.global.t('push.messages.saveSubscriptionFailed')))

      const subData = await subRes.json() as { ok: true, preferences: PushPreferences }
      preferences.value = subData.preferences
      saveStoredPreferences(subData.preferences)
      isSubscribed.value = true
      toast.success(i18n.global.t('push.messages.enabled'))
      return true
    }
    catch (err) {
      error.value = err instanceof Error
        ? err.message
        : i18n.global.t('push.messages.enableFailed')
      toast.error(error.value)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function unsubscribe(): Promise<boolean> {
    if (!isBrowserSupported || isBusy.value)
      return false

    isBusy.value = true
    error.value = null

    try {
      const registration = await getActiveRegistration()
      const sub = registration
        ? await registration.pushManager.getSubscription()
        : null

      if (sub) {
        await fetch('/api/push/unsubscribe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => undefined)

        await sub.unsubscribe()
      }

      isSubscribed.value = false
      toast.success(i18n.global.t('push.messages.disabled'))
      return true
    }
    catch (err) {
      error.value = err instanceof Error
        ? err.message
        : i18n.global.t('push.messages.disableFailed')
      toast.error(error.value)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function toggleEnabled(enabled: boolean): Promise<void> {
    if (enabled)
      await subscribe()
    else
      await unsubscribe()
  }

  async function updatePreferences(patch: Partial<PushPreferences>): Promise<void> {
    const next: PushPreferences = {
      ...preferences.value,
      ...patch,
    }
    preferences.value = next
    saveStoredPreferences(next)

    if (!isSubscribed.value)
      return

    try {
      const registration = await getActiveRegistration()
      const sub = registration
        ? await registration.pushManager.getSubscription()
        : null
      if (!sub) {
        isSubscribed.value = false
        return
      }

      const res = await fetch('/api/push/preferences', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          preferences: next,
        }),
      })

      if (!res.ok) {
        const message = await parseApiError(res, i18n.global.t('push.messages.savePrefsFailed'))
        toast.error(message)
      }
    }
    catch {
      toast.error(i18n.global.t('push.messages.syncPrefsFailed'))
    }
  }

  async function sendTestNotification(): Promise<void> {
    if (!isSubscribed.value || isTesting.value)
      return

    isTesting.value = true
    try {
      const registration = await getActiveRegistration()
      const sub = registration
        ? await registration.pushManager.getSubscription()
        : null
      if (!sub) {
        isSubscribed.value = false
        toast.error(i18n.global.t('push.messages.noActiveSubscription'))
        return
      }

      const res = await fetch('/api/push/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      })

      if (!res.ok) {
        if (res.status === 410 || res.status === 404)
          isSubscribed.value = false
        throw new Error(await parseApiError(res, i18n.global.t('push.messages.testFailed')))
      }

      toast.success(i18n.global.t('push.messages.testSent'))
    }
    catch (err) {
      toast.error(err instanceof Error
        ? err.message
        : i18n.global.t('push.messages.testFailed'))
    }
    finally {
      isTesting.value = false
    }
  }

  onMounted(() => {
    void refreshStatus()
  })

  return {
    isBrowserSupported,
    swAvailable,
    permission,
    isDenied,
    isSubscribed,
    isBusy,
    isTesting,
    error,
    preferences,
    refreshStatus,
    toggleEnabled,
    updatePreferences,
    sendTestNotification,
  }
}
