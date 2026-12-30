/**
 * Browser-safe no-op shim for `node:async_hooks`.
 *
 * `evlog/toolkit` (used by `app/utils/transforms.ts` for `redactEvent`) re-exports
 * `createLoggerStorage` from `evlog/toolkit/storage`, which imports `AsyncLocalStorage`
 * from `node:async_hooks`. Vite externalizes Node built-ins in dev mode and throws on
 * property access before Vue mounts; this shim keeps client bundles browser-safe without
 * affecting Nitro server code.
 */
export class AsyncLocalStorage<T = unknown> {
  getStore(): T | undefined {
    return undefined
  }

  run<R>(_store: T, callback: () => R): R {
    return callback()
  }

  enterWith(_store: T): void {}
  disable(): void {}
}
