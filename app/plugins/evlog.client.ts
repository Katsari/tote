import { initLog, setIdentity } from 'evlog/client'
import { isTauri } from '~/composables/useToteBridge'
import { logClientError } from '~/utils/logger'

let globalErrorHooksInstalled = false

export default defineNuxtPlugin((nuxtApp) => {
  const runtime = isTauri() ? 'tauri' : 'browser'
  const devIngest = import.meta.dev && runtime === 'browser'

  initLog({
    enabled: true,
    service: 'tote-ui',
    console: true,
    pretty: import.meta.dev,
    minLevel: import.meta.dev ? 'debug' : 'warn',
    transport: {
      // Only forward client events to Nitro in browser dev; Tauri SPA has no HTTP server.
      enabled: devIngest,
      endpoint: '/api/_evlog/ingest',
    },
  })

  setIdentity({
    app: 'tote',
    runtime,
  })

  nuxtApp.hook('vue:error', (err, _instance, info) => {
    logClientError('ui.vue_error', err, {
      info,
      why: 'Unhandled error inside a Vue component lifecycle or render',
      fix: 'Check the component stack in the diagnostic log',
    })
  })

  if (!globalErrorHooksInstalled && typeof window !== 'undefined') {
    globalErrorHooksInstalled = true
    window.addEventListener('error', (event) => {
      logClientError('ui.window_error', event.error ?? event.message, {
        filename: event.filename || undefined,
        line: event.lineno || undefined,
        why: 'Uncaught runtime exception in the webview',
        fix: 'Reproduce the action and inspect the error message in the diagnostic log',
      })
    })
    window.addEventListener('unhandledrejection', (event) => {
      logClientError('ui.unhandled_rejection', event.reason, {
        why: 'Async operation rejected without a catch handler',
        fix: 'Handle the rejected promise in the caller or check the IPC error message',
      })
    })
  }
})
