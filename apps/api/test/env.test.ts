import { describe, expect, it } from 'vitest'
import { parseEnv } from '../src/env.js'

const BASE_LIVE_ENV = {
  BAMBU_IP: '192.168.1.50',
  BAMBU_SERIAL: '01P00A123456789',
  BAMBU_ACCESS_CODE: '12345678',
}

describe('parseEnv', () => {
  it('parses valid environment variables with defaults', () => {
    const env = parseEnv(BASE_LIVE_ENV)

    expect(env).toEqual({
      PORT: 3001,
      HOST: '0.0.0.0',
      BAMBU_MOCK: false,
      BAMBU_READ_ONLY: false,
      BAMBU_IP: '192.168.1.50',
      BAMBU_SERIAL: '01P00A123456789',
      BAMBU_ACCESS_CODE: '12345678',
      GO2RTC_URL: 'http://127.0.0.1:1984',
      PUBLIC_DIR: undefined,
    })
  })

  it('coerces custom port and accepts optional fields', () => {
    const env = parseEnv({
      PORT: '4000',
      HOST: '127.0.0.1',
      BAMBU_IP: '10.0.0.20',
      BAMBU_SERIAL: 'SERIAL1',
      BAMBU_ACCESS_CODE: '87654321',
      GO2RTC_URL: 'http://localhost:1984',
      PUBLIC_DIR: '/app/public',
    })

    expect(env.PORT).toBe(4000)
    expect(env.HOST).toBe('127.0.0.1')
    expect(env.PUBLIC_DIR).toBe('/app/public')
  })

  it('parses boolean flags strictly without coercing "false" to true', () => {
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: 'true' }).BAMBU_READ_ONLY).toBe(true)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: '1' }).BAMBU_READ_ONLY).toBe(true)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: ' TRUE ' }).BAMBU_READ_ONLY).toBe(true)

    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: 'false' }).BAMBU_READ_ONLY).toBe(false)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: '0' }).BAMBU_READ_ONLY).toBe(false)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: '' }).BAMBU_READ_ONLY).toBe(false)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: undefined }).BAMBU_READ_ONLY).toBe(false)

    expect(parseEnv({ BAMBU_MOCK: 'true' }).BAMBU_MOCK).toBe(true)
    expect(parseEnv({ BAMBU_MOCK: '1' }).BAMBU_MOCK).toBe(true)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_MOCK: 'false' }).BAMBU_MOCK).toBe(false)
    expect(parseEnv({ ...BASE_LIVE_ENV, BAMBU_MOCK: '0' }).BAMBU_MOCK).toBe(false)
  })

  it('rejects invalid boolean flag values', () => {
    expect(() => parseEnv({ ...BASE_LIVE_ENV, BAMBU_READ_ONLY: 'yes' })).toThrow()
    expect(() => parseEnv({ ...BASE_LIVE_ENV, BAMBU_MOCK: 'invalid' })).toThrow()
  })

  it('allows omitting printer credentials when BAMBU_MOCK is true', () => {
    const env = parseEnv({
      BAMBU_MOCK: 'true',
      BAMBU_READ_ONLY: 'true',
    })

    expect(env.BAMBU_MOCK).toBe(true)
    expect(env.BAMBU_READ_ONLY).toBe(true)
    expect(env.BAMBU_IP).toBe('')
    expect(env.BAMBU_SERIAL).toBe('')
    expect(env.BAMBU_ACCESS_CODE).toBe('')
  })

  it('trims printer credentials on parse', () => {
    const env = parseEnv({
      BAMBU_IP: '  192.168.1.50  ',
      BAMBU_SERIAL: ' 01P00A123456789\n',
      BAMBU_ACCESS_CODE: '\t12345678 ',
    })

    expect(env.BAMBU_IP).toBe('192.168.1.50')
    expect(env.BAMBU_SERIAL).toBe('01P00A123456789')
    expect(env.BAMBU_ACCESS_CODE).toBe('12345678')
  })

  it('throws when required printer credentials are missing or blank in live mode', () => {
    expect(() => parseEnv({})).toThrow()
    expect(() => parseEnv({ BAMBU_MOCK: 'false' })).toThrow()
    expect(() => parseEnv({ ...BASE_LIVE_ENV, BAMBU_IP: '   ' })).toThrow()
    expect(() => parseEnv({ ...BASE_LIVE_ENV, BAMBU_SERIAL: '' })).toThrow()
    expect(() => parseEnv({ ...BASE_LIVE_ENV, BAMBU_ACCESS_CODE: '' })).toThrow()
  })

  it('parses optional push and data directory environment variables and rejects partial VAPID keys', () => {
    const env = parseEnv({
      BAMBU_MOCK: 'true',
      DATA_DIR: '/var/lib/bambu-sprout',
      VAPID_PUBLIC_KEY: 'pub-key',
      VAPID_PRIVATE_KEY: 'priv-key',
      VAPID_SUBJECT: 'mailto:admin@example.com',
    })

    expect(env.DATA_DIR).toBe('/var/lib/bambu-sprout')
    expect(env.VAPID_PUBLIC_KEY).toBe('pub-key')
    expect(env.VAPID_PRIVATE_KEY).toBe('priv-key')
    expect(env.VAPID_SUBJECT).toBe('mailto:admin@example.com')

    expect(() => parseEnv({ BAMBU_MOCK: 'true', VAPID_PUBLIC_KEY: 'only-pub' })).toThrow()
    expect(() => parseEnv({ BAMBU_MOCK: 'true', VAPID_PRIVATE_KEY: 'only-priv' })).toThrow()
  })
})
