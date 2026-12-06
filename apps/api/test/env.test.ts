import { describe, expect, it } from 'vitest'
import { parseEnv } from '../src/env.js'

describe('parseEnv', () => {
  it('parses valid environment variables with defaults', () => {
    const env = parseEnv({
      BAMBU_IP: '192.168.1.50',
      BAMBU_SERIAL: '01P00A123456789',
      BAMBU_ACCESS_CODE: '12345678',
    })

    expect(env).toEqual({
      PORT: 3001,
      HOST: '0.0.0.0',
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

  it('throws when required variables are missing', () => {
    expect(() => parseEnv({})).toThrow()
  })
})
