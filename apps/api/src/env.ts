import { z } from 'zod'

const envBooleanSchema = z.preprocess((value) => {
  if (value === undefined)
    return false
  if (typeof value === 'boolean')
    return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === '' || normalized === 'false' || normalized === '0')
      return false
    if (normalized === 'true' || normalized === '1')
      return true
  }
  return value
}, z.boolean())

export const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default('0.0.0.0'),
  BAMBU_MOCK: envBooleanSchema,
  BAMBU_READ_ONLY: envBooleanSchema,
  BAMBU_IP: z.string().trim().default(''),
  BAMBU_SERIAL: z.string().trim().default(''),
  BAMBU_ACCESS_CODE: z.string().trim().default(''),
  GO2RTC_URL: z.string().url().default('http://127.0.0.1:1984'),
  SLICER_URL: z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '')
      return undefined
    return value
  }, z.string().url().optional()),
  PUBLIC_DIR: z.string().min(1).optional(),
  DATA_DIR: z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '')
      return undefined
    return value
  }, z.string().min(1).optional()),
  VAPID_PUBLIC_KEY: z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '')
      return undefined
    return value
  }, z.string().min(1).optional()),
  VAPID_PRIVATE_KEY: z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '')
      return undefined
    return value
  }, z.string().min(1).optional()),
  VAPID_SUBJECT: z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '')
      return undefined
    return value
  }, z.string().min(1).optional()),
}).superRefine((data, ctx) => {
  if ((data.VAPID_PUBLIC_KEY && !data.VAPID_PRIVATE_KEY) || (!data.VAPID_PUBLIC_KEY && data.VAPID_PRIVATE_KEY)) {
    ctx.addIssue({
      code: 'custom',
      path: [
        data.VAPID_PUBLIC_KEY ? 'VAPID_PRIVATE_KEY' : 'VAPID_PUBLIC_KEY',
      ],
      message: 'Both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together',
    })
  }

  if (data.BAMBU_MOCK)
    return

  if (data.BAMBU_IP.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['BAMBU_IP'],
      message: 'BAMBU_IP is required when BAMBU_MOCK is false',
    })
  }
  if (data.BAMBU_SERIAL.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['BAMBU_SERIAL'],
      message: 'BAMBU_SERIAL is required when BAMBU_MOCK is false',
    })
  }
  if (data.BAMBU_ACCESS_CODE.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['BAMBU_ACCESS_CODE'],
      message: 'BAMBU_ACCESS_CODE is required when BAMBU_MOCK is false',
    })
  }
})

export type AppEnv = z.infer<typeof envSchema>

export function parseEnv(source: Record<string, string | undefined>): AppEnv {
  return envSchema.parse(source)
}
