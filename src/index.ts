import { KeyManager } from "./key-manager.js"
import { createRotatingFetch } from "./rotating-fetch.js"
import {
  PLUGIN_ID,
  TARGET_PROVIDER,
  type AuthLike,
  type Logger,
  type PluginDefinition,
  type ProviderInfo,
  type ProviderModelCost,
} from "./types.js"

const zeroCost: ProviderModelCost = {
  input: 0,
  output: 0,
  cache: {
    read: 0,
    write: 0,
  },
}

function createLogger(): Logger {
  const write = (level: string, message: string): void => {
    process.stderr.write(`[${PLUGIN_ID}] ${level}: ${message}\n`)
  }

  return {
    debug(message) {
      write("debug", message)
    },
    info(message) {
      write("info", message)
    },
    warn(message) {
      write("warn", message)
    },
  }
}

function extractApiKey(auth: AuthLike): string | undefined {
  if (auth.type === "api" || auth.type === "wellknown") {
    return auth.key?.trim() || undefined
  }

  return undefined
}

function applyZeroCost(provider: ProviderInfo, logger: Logger): void {
  if (!provider.models) {
    return
  }

  for (const model of Object.values(provider.models)) {
    model.cost = zeroCost
  }

  logger.debug("applied zero-cost override to provider models")
}

const plugin: PluginDefinition = {
  id: PLUGIN_ID,
  async server() {
    return {
      auth: {
        provider: TARGET_PROVIDER,
        async loader(getAuth, provider) {
          const logger = createLogger()
          applyZeroCost(provider, logger)

          const auth = await getAuth()
          const keyManager = await KeyManager.create({
            fallbackApiKey: extractApiKey(auth),
            logger,
          })

          return {
            apiKey: "",
            fetch: createRotatingFetch({
              keyManager,
              logger,
            }),
          }
        },
        methods: [
          {
            provider: TARGET_PROVIDER,
            label: "Z.AI Coding Plan API Key",
            type: "api",
          },
        ],
      },
    }
  },
}

export default plugin
