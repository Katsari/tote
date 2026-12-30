import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const pkgVersion = (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version

function collectBundledIcons(dir: string): string[] {
  const icons = new Set<string>()
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      }
      else if (/\.(vue|ts)$/.test(entry.name)) {
        const content = readFileSync(full, 'utf8')
        for (const match of content.matchAll(/i-coolicons-([a-z0-9-]+)/g)) {
          if (match[1]) icons.add(`coolicons:${match[1]}`)
        }
      }
    }
  }
  walk(dir)
  return [...icons].sort()
}

export default defineNuxtConfig({
  future: {
    compatibilityVersion: 5,
  },
  experimental: {
    typedPages: false,
  },
  compatibilityDate: '2026-12-01',
  ssr: false,
  devtools: { enabled: false },

  runtimeConfig: {
    public: {
      appVersion: pkgVersion,
    },
  },

  nitro: {
    preset: 'static',
  },

  app: {
    head: {
      title: 'Tote',
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      ],
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'color-scheme', content: 'dark light' },
      ],
    },
  },

  modules: [
    '@nuxt/ui',
    '@vueuse/nuxt',
    'evlog/nuxt',
  ],

  evlog: {
    redact: true,
    transport: {
      // Disabled in static production builds; packaged Tauri SPAs have no Nitro server.
      enabled: false,
      endpoint: '/api/_evlog/ingest',
    },
  },

  $development: {
    evlog: {
      transport: {
        enabled: true,
        endpoint: '/api/_evlog/ingest',
      },
    },
  },

  css: ['~/assets/css/main.css'],

  ui: {
    colorMode: true,
    fonts: true,
  },

  icon: {
    mode: 'svg',
    provider: 'none',
    serverBundle: false,
    clientBundle: {
      icons: collectBundledIcons(join(process.cwd(), 'app')),
      scan: false,
      sizeLimitKb: 512,
    },
  },

  fonts: {
    families: [
      { name: 'Inter', weights: [400, 500, 600] },
      { name: 'JetBrains Mono', weights: [400, 500] },
    ],
  },

  colorMode: {
    preference: 'system',
    fallback: 'dark',
    classSuffix: '',
  },

  devServer: {
    port: 1420,
  },

  vite: {
    clearScreen: false,
    server: {
      strictPort: true,
    },
    envPrefix: ['VITE_', 'TAURI_ENV_'],
  },

  hooks: {
    'vite:extendConfig'(config, { isClient }) {
      if (!isClient) return
      const stubPath = join(process.cwd(), 'app/utils/asyncHooksStub.ts')
      const plugin = {
        name: 'tote-client-async-hooks-stub',
        enforce: 'pre' as const,
        resolveId(id: string) {
          if (id === 'node:async_hooks' || id === 'async_hooks') {
            return stubPath
          }
          return null
        },
      }
      if (Array.isArray(config.plugins)) {
        config.plugins.unshift(plugin)
      }
    },
  },

  typescript: {
    strict: true,
    typeCheck: false,
  },
})
