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
 * Optional USD-per-1M-token pricing overrides for Phase 2 BYOK AI actions.
 * Populate with user-configured provider rates when estimating local cost.
 */
export const TOTE_AI_MODEL_COSTS: Record<string, ModelCost> = {}

/**
 * Phase 2 helper: wraps `evlog/ai`'s `createAILogger` with privacy-safe defaults.
 * Prompt, output, and tool input capture stay disabled unless explicitly enabled
 * (and paired with a redaction transform).
 *
 * Import this module dynamically so `evlog/ai` and `ai` stay out of the initial SPA bundle.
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
 * Phase 2 helper: creates an AI SDK telemetry integration (compatible with AI SDK v6 and v7)
 * that attaches token usage, tool execution timing, and errors to the active wide event.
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
