import { z } from 'zod'

export const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default('0.0.0.0'),
  BAMBU_IP: z.string().min(1, 'BAMBU_IP is required'),
  BAMBU_SERIAL: z.string().min(1, 'BAMBU_SERIAL is required'),
  BAMBU_ACCESS_CODE: z.string().min(1, 'BAMBU_ACCESS_CODE is required'),
  GO2RTC_URL: z.string().url().default('http://127.0.0.1:1984'),
  PUBLIC_DIR: z.string().min(1).optional(),
})

export type AppEnv = z.infer<typeof envSchema>

export function parseEnv(source: Record<string, string | undefined>): AppEnv {
  return envSchema.parse(source)
}
