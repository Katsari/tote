import { initLog, setIdentity } from 'evlog/client'
import { isTauri } from '~/composables/useToteBridge'

export default defineNuxtPlugin(() => {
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
})
