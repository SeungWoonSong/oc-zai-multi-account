export const DEFAULT_KEYS_FILE_PATH = "~/.config/opencode/zai-keys.json"
export const DEFAULT_COOLDOWN_MS = 60_000
export const PLUGIN_ID = "oc-zai-multi-account"
export const TARGET_PROVIDER = "zai-coding-plan"
export const TARGET_BASE_URL = "https://api.z.ai/api/coding/paas/v4"

export type ProcessEnvLike = Record<string, string | undefined>

export interface KeyEntry {
  id: string
  label: string
  apiKey: string
  enabled: boolean
}

export interface KeyState extends KeyEntry {
  cooldownUntil: number
  failCount: number
}

export interface RotationConfig {
  strategy: "round-robin"
  cooldownMs: number
}

export interface KeysFile {
  keys: KeyEntry[]
  rotation?: Partial<RotationConfig>
}

export interface KeyManagerOptions {
  keysFilePath?: string
  env?: ProcessEnvLike
  fallbackApiKey?: string | undefined
  fallbackLabel?: string
  cooldownMs?: number
  logger?: Logger
}

export interface RotatingFetchOptions {
  keyManager: KeyManagerLike
  baseFetch?: typeof fetch
  logger?: Logger
}

export interface Logger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
}

export interface KeyManagerLike {
  getNextKey(): Promise<KeyState>
  markCooldown(keyId: string): void
  markDisabled(keyId: string): void
  markFailure(keyId: string): void
  getStatus(): KeyState[]
}

export interface ProviderModelCost {
  input: number
  output: number
  cache?: {
    read: number
    write: number
  }
}

export interface ProviderModel {
  cost?: ProviderModelCost
}

export interface ProviderInfo {
  models?: Record<string, ProviderModel>
}

export interface AuthLike {
  type: "oauth" | "api" | "wellknown"
  key?: string
  token?: string
}

export interface PluginAuthLoaderResult {
  apiKey: string
  fetch: typeof fetch
}

export interface PluginAuthMethod {
  provider: string
  label: string
  type: "api"
}

export interface PluginDefinition {
  id: string
  server: (_input: unknown, _options?: Record<string, unknown>) => Promise<{
    auth: {
      provider: string
      loader: (getAuth: () => Promise<AuthLike>, provider: ProviderInfo) => Promise<PluginAuthLoaderResult>
      methods: PluginAuthMethod[]
    }
  }>
}
