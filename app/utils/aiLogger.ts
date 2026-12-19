import type { RequestLogger } from 'evlog'
import {
  createAILogger,
  createEvlogIntegration,
  type AILogger,
  type AILoggerOptions,
  type EvlogTelemetry,
  type ModelCost,
} from 'evlog/ai'

/**
 * Optional USD-per-1M-token pricing overrides for BYOK AI cost estimates.
 */
export const TOTE_AI_MODEL_COSTS: Record<string, ModelCost> = {}

/**
 * Wraps `evlog/ai`'s `createAILogger` with prompt, output, and tool input
 * capture disabled by default. Import dynamically to keep `ai` out of the initial bundle.
 */
export function createToteAILogger(log: RequestLogger, options: AILoggerOptions = {}): AILogger {
  return createAILogger(log, {
    prompt: false,
    output: false,
    toolInputs: false,
    cost: TOTE_AI_MODEL_COSTS,
    ...options,
  })
}

/**
 * Creates an AI SDK telemetry integration that attaches usage, timing, and errors
 * to the active wide event.
 */
export function createToteAITelemetry(
  logOrAi: RequestLogger | AILogger,
  options: AILoggerOptions = {},
): EvlogTelemetry {
  return createEvlogIntegration(logOrAi, {
    prompt: false,
    output: false,
    toolInputs: false,
    ...options,
  })
}
