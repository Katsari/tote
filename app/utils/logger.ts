import { log } from 'evlog/client'

export type ClipLogOperation =
  | 'clip.captured'
  | 'clip.paste'
  | 'clip.redact'
  | 'clip.transform'
  | 'clip.delete'
  | 'clip.update'
  | 'clip.search'
  | 'clip.ocr'
  | 'scratchpad.transform'
  | 'bundle.compile'
  | 'ai.action'
  | 'window.mode'
  | 'window.shown'

export function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function elapsedMs(startMs: number): number {
  return Math.round((nowMs() - startMs) * 100) / 100
}

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

let cachedInvokePromise: Promise<TauriInvoke | null> | null = null

function forwardToTauri(
  level: 'debug' | 'info' | 'warn' | 'error',
  operation: string,
  fields: Record<string, unknown>,
): void {
  if (level === 'debug') return
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return

  if (!cachedInvokePromise) {
    cachedInvokePromise = import('@tauri-apps/api/core')
      .then(mod => mod.invoke as TauriInvoke)
      .catch(() => null)
  }

  void cachedInvokePromise.then((invoke) => {
    if (!invoke) return
    return invoke('log_client_event', { level, operation, fields }).catch(() => {})
  })
}

/** Emits one structured client event. Never pass raw clip content or secrets. */
export function logClientEvent(
  operation: ClipLogOperation,
  fields: Record<string, unknown>,
  level: 'debug' | 'info' | 'warn' = 'info',
): void {
  log[level]({
    operation,
    ...fields,
  })
  forwardToTauri(level, operation, fields)
}

export interface ClientErrorFields extends Record<string, unknown> {
  why?: string
  fix?: string
}

function readErrorMeta(error: unknown): { why?: string, fix?: string } {
  if (!error || typeof error !== 'object') return {}
  const record = error as Record<string, unknown>
  return {
    why: typeof record.why === 'string' && record.why ? record.why : undefined,
    fix: typeof record.fix === 'string' && record.fix ? record.fix : undefined,
  }
}

/** Emits a structured client error event with optional why/fix context and no raw user content. */
export function logClientError(
  operation: string,
  error: unknown,
  fields: ClientErrorFields = {},
): void {
  const message = error instanceof Error ? error.message : String(error)
  const name = error instanceof Error ? error.name : 'Error'
  const meta = readErrorMeta(error)
  const payload: Record<string, unknown> = {
    error: { name, message },
    ...fields,
  }
  if (meta.why && !payload.why) payload.why = meta.why
  if (meta.fix && !payload.fix) payload.fix = meta.fix
  log.error({
    operation,
    ...payload,
  })
  forwardToTauri('error', operation, payload)
}
