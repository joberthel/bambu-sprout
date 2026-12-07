import type { HmsResolvedEntry, HmsSeverity } from './hms.js'
import type { GcodeState, PrinterState } from './mqtt.js'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { generateVAPIDKeys, sendNotification } from 'web-push'
import { z } from 'zod'

export type PushMinSeverity = 'warning' | 'error' | 'fatal'

export interface PushPreferences {
  onPrintFinished: boolean
  onProblem: boolean
  minSeverity: PushMinSeverity
}

export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  onPrintFinished: true,
  onProblem: true,
  minSeverity: 'warning',
}

export const pushPreferencesSchema = z.object({
  onPrintFinished: z.boolean().default(DEFAULT_PUSH_PREFERENCES.onPrintFinished),
  onProblem: z.boolean().default(DEFAULT_PUSH_PREFERENCES.onProblem),
  minSeverity: z.enum(['warning', 'error', 'fatal']).default(DEFAULT_PUSH_PREFERENCES.minSeverity),
})

export const pushPreferencesPatchSchema = z.object({
  onPrintFinished: z.boolean().optional(),
  onProblem: z.boolean().optional(),
  minSeverity: z.enum(['warning', 'error', 'fatal']).optional(),
})

export const webPushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(256),
  }),
})

export type WebPushSubscription = z.infer<typeof webPushSubscriptionSchema>

export interface StoredPushSubscription {
  subscription: WebPushSubscription
  preferences: PushPreferences
  createdAt: string
  updatedAt: string
}

export interface VapidConfig {
  publicKey: string
  privateKey: string
  subject: string
}

interface PushStoreFile {
  vapid?: VapidConfig
  subscriptions: StoredPushSubscription[]
}

export type PushEventType = 'print_finished' | 'print_failed' | 'hms_problem' | 'test'

export interface PushNotificationPayload {
  title: string
  body: string
  tag: string
  url: string
  event: PushEventType
  severity?: HmsSeverity
}

export type PushSender = (
  subscription: WebPushSubscription,
  payload: string,
  options: {
    vapidDetails: {
      subject: string
      publicKey: string
      privateKey: string
    }
  },
) => Promise<unknown>

export interface PushServiceOptions {
  dataDir?: string
  vapidPublicKey?: string
  vapidPrivateKey?: string
  vapidSubject?: string
  sender?: PushSender
  logger?: {
    warn: (obj: unknown, msg?: string) => void
  }
}

const DEFAULT_VAPID_SUBJECT = 'mailto:noreply@bambu-sprout.local'

const ACTIVE_PRINT_STATES: ReadonlySet<GcodeState> = new Set([
  'RUNNING',
  'PREPARE',
  'PAUSE',
])

const SEVERITY_RANK: Readonly<Record<HmsSeverity, number>> = {
  info: 0,
  warning: 1,
  error: 2,
  fatal: 3,
}

const SEVERITY_LABEL_DE: Readonly<Record<HmsSeverity, string>> = {
  info: 'Info',
  warning: 'Warnung',
  error: 'Fehler',
  fatal: 'Kritisch',
}

const storedFileSchema = z.object({
  vapid: z.object({
    publicKey: z.string().min(1),
    privateKey: z.string().min(1),
    subject: z.string().min(1),
  }).optional(),
  subscriptions: z.array(z.object({
    subscription: webPushSubscriptionSchema,
    preferences: pushPreferencesSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })).default([]),
})

function isGonePushError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null)
    return false
  const statusCode = (err as { statusCode?: unknown }).statusCode
  return statusCode === 404 || statusCode === 410
}

function defaultSender(
  subscription: WebPushSubscription,
  payload: string,
  options: { vapidDetails: VapidConfig },
): Promise<unknown> {
  return sendNotification(subscription, payload, options)
}

function pickHighestSeverityEntry(entries: readonly HmsResolvedEntry[]): HmsResolvedEntry {
  let best = entries[0]!
  for (const entry of entries) {
    if (SEVERITY_RANK[entry.severity] > SEVERITY_RANK[best.severity])
      best = entry
  }
  return best
}

export class PushService {
  private readonly storeFilePath: string | null
  private readonly sender: PushSender
  private readonly logger?: PushServiceOptions['logger']
  private readonly explicitVapid?: VapidConfig
  private readonly vapidSubject: string
  private vapid: VapidConfig | null = null
  private subscriptions = new Map<string, StoredPushSubscription>()
  private persistChain: Promise<void> = Promise.resolve()
  private initPromise: Promise<void> | null = null

  private prevGcodeState: GcodeState | null = null
  private prevHmsIds: Set<string> | null = null

  constructor(options: PushServiceOptions = {}) {
    this.storeFilePath = options.dataDir
      ? path.join(options.dataDir, 'push.json')
      : null
    this.sender = options.sender ?? defaultSender
    this.logger = options.logger
    this.vapidSubject = options.vapidSubject ?? DEFAULT_VAPID_SUBJECT

    if (options.vapidPublicKey && options.vapidPrivateKey) {
      this.explicitVapid = {
        publicKey: options.vapidPublicKey,
        privateKey: options.vapidPrivateKey,
        subject: this.vapidSubject,
      }
      this.vapid = this.explicitVapid
    }
  }

  async init(): Promise<void> {
    if (this.initPromise)
      return this.initPromise

    this.initPromise = this.loadOrInitialize()
    return this.initPromise
  }

  private async loadOrInitialize(): Promise<void> {
    let loaded: PushStoreFile | null = null

    if (this.storeFilePath && existsSync(this.storeFilePath)) {
      try {
        const raw = await readFile(this.storeFilePath, 'utf8')
        const parsed = storedFileSchema.safeParse(JSON.parse(raw))
        if (parsed.success) {
          loaded = parsed.data
          for (const item of parsed.data.subscriptions)
            this.subscriptions.set(item.subscription.endpoint, item)
        }
      }
      catch (err) {
        this.logger?.warn({ err }, 'Failed to load push store; starting fresh')
      }
    }

    if (this.explicitVapid) {
      this.vapid = this.explicitVapid
    }
    else if (loaded?.vapid) {
      this.vapid = loaded.vapid
    }
    else {
      const keys = generateVAPIDKeys()
      this.vapid = {
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
        subject: this.vapidSubject,
      }
      await this.persist()
    }
  }

  private async persist(): Promise<void> {
    if (!this.storeFilePath)
      return

    const targetPath = this.storeFilePath
    const task = this.persistChain.then(async () => {
      try {
        await mkdir(path.dirname(targetPath), { recursive: true })
        const data: PushStoreFile = {
          vapid: this.vapid ?? undefined,
          subscriptions: [
            ...this.subscriptions.values(),
          ],
        }
        const tempPath = `${targetPath}.tmp`
        await writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8')
        await rename(tempPath, targetPath)
      }
      catch (err) {
        this.logger?.warn({ err }, 'Failed to persist push store')
      }
    })

    this.persistChain = task.catch(() => undefined)
    await task
  }

  async getPublicKey(): Promise<string> {
    await this.init()
    return this.vapid!.publicKey
  }

  getSubscriptionPreferences(endpoint: string): PushPreferences | null {
    return this.subscriptions.get(endpoint)?.preferences ?? null
  }

  listSubscriptions(): StoredPushSubscription[] {
    return [
      ...this.subscriptions.values(),
    ]
  }

  async subscribe(
    subscription: WebPushSubscription,
    preferences?: Partial<PushPreferences>,
  ): Promise<StoredPushSubscription> {
    await this.init()
    const now = new Date().toISOString()
    const existing = this.subscriptions.get(subscription.endpoint)
    const mergedPrefs: PushPreferences = {
      ...(existing?.preferences ?? DEFAULT_PUSH_PREFERENCES),
      ...preferences,
    }

    const record: StoredPushSubscription = {
      subscription,
      preferences: mergedPrefs,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }

    this.subscriptions.set(subscription.endpoint, record)
    await this.persist()
    return record
  }

  async updatePreferences(
    endpoint: string,
    patch: Partial<PushPreferences>,
  ): Promise<StoredPushSubscription | null> {
    await this.init()
    const existing = this.subscriptions.get(endpoint)
    if (!existing)
      return null

    const updated: StoredPushSubscription = {
      ...existing,
      preferences: {
        ...existing.preferences,
        ...patch,
      },
      updatedAt: new Date().toISOString(),
    }

    this.subscriptions.set(endpoint, updated)
    await this.persist()
    return updated
  }

  async unsubscribe(endpoint: string): Promise<boolean> {
    await this.init()
    const existed = this.subscriptions.delete(endpoint)
    if (existed)
      await this.persist()
    return existed
  }

  async sendTest(endpoint: string): Promise<{ ok: true } | { ok: false, reason: 'not_found' | 'expired' | 'failed' }> {
    await this.init()
    const record = this.subscriptions.get(endpoint)
    if (!record)
      return { ok: false, reason: 'not_found' }

    const payload: PushNotificationPayload = {
      title: 'Bambu Sprout',
      body: 'Push-Benachrichtigungen sind aktiv.',
      tag: 'bambu-sprout-test',
      url: '/',
      event: 'test',
    }

    try {
      await this.sender(record.subscription, JSON.stringify(payload), {
        vapidDetails: this.vapid!,
      })
      return { ok: true }
    }
    catch (err) {
      if (isGonePushError(err)) {
        this.subscriptions.delete(endpoint)
        await this.persist()
        return { ok: false, reason: 'expired' }
      }
      this.logger?.warn({ err }, 'Test push notification failed')
      return { ok: false, reason: 'failed' }
    }
  }

  async notify(
    payload: PushNotificationPayload,
    predicate: (prefs: PushPreferences) => boolean,
  ): Promise<number> {
    await this.init()
    if (this.subscriptions.size === 0)
      return 0

    const targets = [
      ...this.subscriptions.values(),
    ].filter(item => predicate(item.preferences))
    if (targets.length === 0)
      return 0

    const serialized = JSON.stringify(payload)
    const vapidDetails = this.vapid!
    const expiredEndpoints: string[] = []
    let sentCount = 0

    await Promise.allSettled(targets.map(async (item) => {
      try {
        await this.sender(item.subscription, serialized, { vapidDetails })
        sentCount += 1
      }
      catch (err) {
        if (isGonePushError(err)) {
          expiredEndpoints.push(item.subscription.endpoint)
          return
        }
        this.logger?.warn({ err, endpoint: item.subscription.endpoint }, 'Failed to send push notification')
      }
    }))

    if (expiredEndpoints.length > 0) {
      for (const endpoint of expiredEndpoints)
        this.subscriptions.delete(endpoint)
      await this.persist()
    }

    return sentCount
  }

  async handleStateUpdate(state: PrinterState): Promise<void> {
    const prevState = this.prevGcodeState
    const prevHms = this.prevHmsIds

    this.prevGcodeState = state.gcodeState
    this.prevHmsIds = new Set(state.hms.map(entry => entry.id))

    const notifications: Array<Promise<number>> = []

    if (prevState !== null && ACTIVE_PRINT_STATES.has(prevState)) {
      const jobLabel = state.jobName.trim()
      if (state.gcodeState === 'FINISH') {
        notifications.push(this.notify(
          {
            title: 'Druck abgeschlossen',
            body: jobLabel.length > 0
              ? `${jobLabel} ist fertig.`
              : 'Dein Druck ist fertig.',
            tag: 'bambu-sprout-print-finished',
            url: '/',
            event: 'print_finished',
          },
          prefs => prefs.onPrintFinished,
        ))
      }
      else if (state.gcodeState === 'FAILED') {
        notifications.push(this.notify(
          {
            title: 'Druck fehlgeschlagen',
            body: jobLabel.length > 0
              ? `${jobLabel} wurde mit Fehler abgebrochen.`
              : 'Ein Druckfehler ist aufgetreten.',
            tag: 'bambu-sprout-print-failed',
            url: '/',
            event: 'print_failed',
            severity: 'error',
          },
          prefs => prefs.onProblem,
        ))
      }
    }

    if (prevHms !== null && state.hms.length > 0) {
      const newEntries = state.hms.filter(entry => !prevHms.has(entry.id))
      const alertEntries = newEntries.filter(entry => SEVERITY_RANK[entry.severity] >= SEVERITY_RANK.warning)
      if (alertEntries.length > 0) {
        const primary = pickHighestSeverityEntry(alertEntries)
        const extraCount = alertEntries.length - 1
        const suffix = extraCount > 0
          ? ` (+${extraCount} weitere)`
          : ''
        notifications.push(this.notify(
          {
            title: `Drucker-Problem (${SEVERITY_LABEL_DE[primary.severity]})`,
            body: `${primary.message} (HMS_${primary.id})${suffix}`,
            tag: `bambu-sprout-hms-${primary.id}`,
            url: '/',
            event: 'hms_problem',
            severity: primary.severity,
          },
          prefs => prefs.onProblem
            && SEVERITY_RANK[primary.severity] >= SEVERITY_RANK[prefs.minSeverity],
        ))
      }
    }

    if (notifications.length > 0)
      await Promise.allSettled(notifications)
  }
}
