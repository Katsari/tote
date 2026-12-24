import { defineEventHandler } from 'h3'

export default defineEventHandler((event) => {
  const log = useLogger(event)
  log.set({
    app: {
      name: 'tote',
      mode: 'dev-server',
    },
  })

  return {
    ok: true,
    service: 'tote',
  }
})
