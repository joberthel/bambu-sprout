import { describe, expect, it } from 'vitest'
import { urlBase64ToUint8Array } from '../src/composables/usePushNotifications'

describe('urlBase64ToUint8Array', () => {
  it('decodes base64url VAPID public keys into a Uint8Array', () => {
    const bytes = urlBase64ToUint8Array('SGVsbG8td29ybGQ_')
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(bytes)).toEqual([
      72,
      101,
      108,
      108,
      111,
      45,
      119,
      111,
      114,
      108,
      100,
      63,
    ])
  })
})
