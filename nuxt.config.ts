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
    serverBundle: false,
    clientBundle: {
      scan: true,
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

  typescript: {
    strict: true,
    typeCheck: false,
  },
})
