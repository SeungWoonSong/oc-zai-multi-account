import { homedir } from "node:os"
import { readFile } from "node:fs/promises"

import {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_KEYS_FILE_PATH,
  type KeyEntry,
  type KeyManagerOptions,
  type KeyState,
  type KeysFile,
  type Logger,
  type ProcessEnvLike,
  type RotationConfig,
} from "./types.js"

const DEFAULT_ROTATION: RotationConfig = {
  strategy: "round-robin",
  cooldownMs: DEFAULT_COOLDOWN_MS,
}

const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
}

function expandHome(filePath: string): string {
  if (filePath === "~") {
    return homedir()
  }

  if (filePath.startsWith("~/")) {
    return `${homedir()}${filePath.slice(1)}`
  }

  return filePath
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizeKeyEntry(entry: Partial<KeyEntry>, index: number): KeyEntry {
  const apiKey = entry.apiKey?.trim() ?? ""
  if (!apiKey) {
    throw new Error(`Key entry at index ${index} is missing apiKey`)
  }

  return {
    id: entry.id?.trim() || `key-${index + 1}`,
    label: entry.label?.trim() || `Key ${index + 1}`,
    apiKey,
    enabled: entry.enabled ?? true,
  }
}

function toKeyState(entry: KeyEntry): KeyState {
  return {
    ...entry,
    cooldownUntil: 0,
    failCount: 0,
  }
}

function parseJsonKeysFile(raw: string): KeysFile {
  const parsed = JSON.parse(raw) as Partial<KeysFile>
  const keys = Array.isArray(parsed.keys) ? parsed.keys.map(normalizeKeyEntry) : []
  const rotation = parsed.rotation ?? {}

  return {
    keys,
    rotation,
  }
}

function parseEnvKeys(env: ProcessEnvLike): KeyEntry[] {
  const keys = env.ZAI_API_KEYS?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)

  if (!keys?.length) {
    return []
  }

  return keys.map((apiKey, index) => ({
    id: `env-${index + 1}`,
    label: `Env Key ${index + 1}`,
    apiKey,
    enabled: true,
  }))
}

export class KeyManager {
  private readonly env: ProcessEnvLike
  private readonly keysFilePath: string
  private readonly fallbackApiKey: string | undefined
  private readonly fallbackLabel: string
  private readonly logger: Logger
  private rotation: RotationConfig
  private keys: KeyState[]
  private currentIndex: number

  private constructor(options: KeyManagerOptions) {
    this.env = options.env ?? process.env
    this.keysFilePath = expandHome(options.keysFilePath ?? DEFAULT_KEYS_FILE_PATH)
    this.fallbackApiKey = options.fallbackApiKey?.trim() || undefined
    this.fallbackLabel = options.fallbackLabel ?? "OpenCode Auth Key"
    this.logger = options.logger ?? noopLogger
    this.rotation = {
      ...DEFAULT_ROTATION,
      cooldownMs: options.cooldownMs ?? DEFAULT_ROTATION.cooldownMs,
    }
    this.keys = []
    this.currentIndex = -1
  }

  static async create(options: KeyManagerOptions = {}): Promise<KeyManager> {
    const manager = new KeyManager(options)
    await manager.loadKeys()
    return manager
  }

  getStatus(): KeyState[] {
    return this.keys.map((key) => ({ ...key }))
  }

  markCooldown(keyId: string): void {
    const key = this.keys.find((entry) => entry.id === keyId)
    if (!key) {
      return
    }

    key.cooldownUntil = Date.now() + this.rotation.cooldownMs
    key.failCount += 1
    this.logger.warn(`cooldown: ${key.label} for ${this.rotation.cooldownMs}ms`)
  }

  markDisabled(keyId: string): void {
    const key = this.keys.find((entry) => entry.id === keyId)
    if (!key) {
      return
    }

    key.enabled = false
    key.failCount += 1
    this.logger.warn(`disabled: ${key.label}`)
  }

  markFailure(keyId: string): void {
    const key = this.keys.find((entry) => entry.id === keyId)
    if (!key) {
      return
    }

    key.failCount += 1
    this.logger.warn(`failure: ${key.label}`)
  }

  async getNextKey(): Promise<KeyState> {
    this.ensureKeysLoaded()
    this.clearExpiredCooldowns()

    const nextIndex = this.findNextReadyIndex()
    if (nextIndex >= 0) {
      this.currentIndex = nextIndex
      const selected = this.keys[nextIndex]
      if (!selected) {
        throw new Error("Selected key index is out of bounds")
      }
      this.logger.debug(`selected: ${selected.label}`)
      return { ...selected }
    }

    const waitMs = this.getShortestCooldownWaitMs()
    if (waitMs === null) {
      throw new Error("No enabled Z.ai keys available")
    }

    this.logger.info(`waiting ${waitMs}ms for cooldown expiry`)
    await sleep(waitMs)
    this.clearExpiredCooldowns()
    return this.getNextKey()
  }

  private async loadKeys(): Promise<void> {
    const envKeys = parseEnvKeys(this.env)
    if (envKeys.length > 0) {
      this.keys = envKeys.map(toKeyState)
      this.rotation = {
        strategy: this.parseStrategy(this.env.ZAI_ROTATION_STRATEGY),
        cooldownMs: this.parseCooldownMs(this.env.ZAI_COOLDOWN_MS),
      }
      this.logger.info(`loaded ${this.keys.length} key(s) from ZAI_API_KEYS`)
      return
    }

    const fileConfig = await this.loadKeysFile()
    if (fileConfig) {
      this.keys = fileConfig.keys.map(toKeyState)
      this.rotation = {
        strategy: this.parseStrategy(this.env.ZAI_ROTATION_STRATEGY, fileConfig.rotation?.strategy),
        cooldownMs: this.parseCooldownMs(
          this.env.ZAI_COOLDOWN_MS,
          fileConfig.rotation?.cooldownMs,
        ),
      }
      this.logger.info(`loaded ${this.keys.length} key(s) from ${this.keysFilePath}`)
      return
    }

    if (this.fallbackApiKey) {
      this.keys = [
        toKeyState({
          id: "auth-1",
          label: this.fallbackLabel,
          apiKey: this.fallbackApiKey,
          enabled: true,
        }),
      ]
      this.logger.info("loaded 1 fallback auth key from OpenCode auth")
      return
    }

    throw new Error(
      `No Z.ai keys found. Configure ${DEFAULT_KEYS_FILE_PATH}, ZAI_API_KEYS, or OpenCode auth.`,
    )
  }

  private async loadKeysFile(): Promise<KeysFile | null> {
    try {
      const raw = await readFile(this.keysFilePath, "utf8")
      const fileConfig = parseJsonKeysFile(raw)
      if (fileConfig.keys.length === 0) {
        return null
      }
      return fileConfig
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : ""

      if (code === "ENOENT") {
        return null
      }

      throw error
    }
  }

  private ensureKeysLoaded(): void {
    if (this.keys.length === 0) {
      throw new Error("KeyManager has no keys loaded")
    }
  }

  private clearExpiredCooldowns(): void {
    const now = Date.now()
    for (const key of this.keys) {
      if (key.cooldownUntil <= now) {
        key.cooldownUntil = 0
      }
    }
  }

  private findNextReadyIndex(): number {
    if (this.keys.length === 0) {
      return -1
    }

    for (let offset = 1; offset <= this.keys.length; offset += 1) {
      const index = (this.currentIndex + offset + this.keys.length) % this.keys.length
      const key = this.keys[index]
      if (!key) {
        continue
      }
      if (key.enabled && key.cooldownUntil === 0) {
        return index
      }
    }

    return -1
  }

  private getShortestCooldownWaitMs(): number | null {
    const enabledCooldowns = this.keys
      .filter((key) => key.enabled && key.cooldownUntil > 0)
      .map((key) => Math.max(0, key.cooldownUntil - Date.now()))

    if (enabledCooldowns.length === 0) {
      return null
    }

    return Math.min(...enabledCooldowns)
  }

  private parseCooldownMs(...candidates: Array<number | string | undefined>): number {
    for (const candidate of candidates) {
      const numeric = typeof candidate === "number" ? candidate : Number(candidate)
      if (Number.isFinite(numeric) && numeric > 0) {
        return numeric
      }
    }

    return DEFAULT_ROTATION.cooldownMs
  }

  private parseStrategy(...candidates: Array<string | undefined>): "round-robin" {
    for (const candidate of candidates) {
      if (!candidate) {
        continue
      }

      if (candidate === "round-robin") {
        return candidate
      }

      this.logger.warn(`unsupported rotation strategy "${candidate}", using round-robin`)
    }

    return DEFAULT_ROTATION.strategy
  }
}
