import { TARGET_BASE_URL, type KeyState, type Logger, type RotatingFetchOptions } from "./types.js"

const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
}

function isTargetRequest(input: RequestInfo | URL): boolean {
  const raw = typeof input === "string"
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url

  return raw.startsWith(TARGET_BASE_URL) || raw.includes("/api/coding/paas/")
}

function withBearerAuth(
  init: RequestInit | undefined,
  apiKey: string,
): RequestInit {
  const headers = new Headers(init?.headers)
  headers.set("Authorization", `Bearer ${apiKey}`)
  headers.delete("x-api-key")

  return {
    ...init,
    headers,
  }
}

function statusNeedsRetry(status: number): boolean {
  return status === 401 || status === 429 || status >= 500
}

async function executeAttempt(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  key: KeyState,
): Promise<Response> {
  return fetchImpl(input, withBearerAuth(init, key.apiKey))
}

export function createRotatingFetch(options: RotatingFetchOptions): typeof fetch {
  const fetchImpl = options.baseFetch ?? fetch
  const logger = options.logger ?? noopLogger

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!isTargetRequest(input)) {
      return fetchImpl(input, init)
    }

    const firstKey = await options.keyManager.getNextKey()
    logger.debug(`request: using ${firstKey.label}`)
    const firstResponse = await executeAttempt(fetchImpl, input, init, firstKey)

    if (!statusNeedsRetry(firstResponse.status)) {
      return firstResponse
    }

    if (firstResponse.status === 429) {
      options.keyManager.markCooldown(firstKey.id)
    } else if (firstResponse.status === 401) {
      options.keyManager.markDisabled(firstKey.id)
    } else {
      options.keyManager.markFailure(firstKey.id)
    }

    const retryKey = await options.keyManager.getNextKey()
    logger.warn(
      `retry: status ${firstResponse.status} on ${firstKey.label}, switching to ${retryKey.label}`,
    )
    return executeAttempt(fetchImpl, input, init, retryKey)
  }
}
