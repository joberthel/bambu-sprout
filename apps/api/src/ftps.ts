import type { AccessOptions, FileInfo } from 'basic-ftp'
import { Client } from 'basic-ftp'

export interface FtpsConfig {
  ip: string
  accessCode: string
  port?: number
}

export interface SdCardFile {
  name: string
  path: string
  size: number
  modifiedAt: string
}

export interface FtpClientLike {
  access: (options: AccessOptions) => Promise<unknown>
  list: (path?: string) => Promise<Pick<FileInfo, 'name' | 'size' | 'rawModifiedAt' | 'isFile'>[]>
  close: () => void
}

const PRINT_FILE_PATTERN = /\.(?:3mf|gcode)$/i
const TIMELAPSE_FILE_PATTERN = /\.mp4$/i

export class BambuFtpsClient {
  private readonly config: Required<FtpsConfig>
  private readonly createClient: () => FtpClientLike

  constructor(config: FtpsConfig, createClient: () => FtpClientLike = () => new Client()) {
    this.config = {
      ...config,
      port: config.port ?? 990,
    }
    this.createClient = createClient
  }

  async listPrintFiles(directory = '/'): Promise<SdCardFile[]> {
    return this.listFiltered(directory, PRINT_FILE_PATTERN)
  }

  async listTimelapses(directory = '/timelapse'): Promise<SdCardFile[]> {
    return this.listFiltered(directory, TIMELAPSE_FILE_PATTERN)
  }

  private async listFiltered(directory: string, pattern: RegExp): Promise<SdCardFile[]> {
    const client = this.createClient()
    try {
      await client.access({
        host: this.config.ip,
        port: this.config.port,
        user: 'bblp',
        password: this.config.accessCode,
        secure: 'implicit',
        secureOptions: {
          rejectUnauthorized: false,
        },
      })

      const entries = await client.list(directory)
      const normalizedDir = directory.endsWith('/')
        ? directory.slice(0, -1)
        : directory

      return entries
        .filter(entry => entry.isFile && pattern.test(entry.name))
        .map(entry => ({
          name: entry.name,
          path: `${normalizedDir}/${entry.name}`,
          size: entry.size,
          modifiedAt: entry.rawModifiedAt,
        }))
    }
    finally {
      client.close()
    }
  }
}
