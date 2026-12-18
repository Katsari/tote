import { log } from 'evlog/client'

export type McpAuditAction =
  | 'mcp.clip.share'
  | 'mcp.clip.unshare'
  | 'mcp.client.consent'
  | 'mcp.client.revoke'
  | 'mcp.tool.call'
  | 'mcp.bundle.export'

export type McpAuditOutcome = 'success' | 'failure' | 'denied'

export interface McpAuditInput {
  action: McpAuditAction
  actor: {
    id: string
    type: 'user' | 'agent' | 'system'
    name?: string
  }
  target: {
    type: 'clip' | 'mcp_client' | 'bundle' | 'scratchpad'
    id: string
  }
  outcome: McpAuditOutcome
  reason?: string
}

/**
 * Builds an evlog-compatible audit payload (matches `event.audit` / `log.audit()`
 * so Phase 2 server and MCP handlers can pass it directly to `log.audit(...)`).
 */
export function buildMcpAuditInput(input: McpAuditInput): McpAuditInput {
  return {
    action: input.action,
    actor: { ...input.actor },
    target: { ...input.target },
    outcome: input.outcome,
    ...(input.reason ? { reason: input.reason } : {}),
  }
}

/**
 * Records an MCP visibility, consent, or tool-call audit event from the UI.
 * Never includes raw clip text or secrets.
 */
export function recordMcpAudit(input: McpAuditInput, extra: Record<string, unknown> = {}): void {
  const audit = buildMcpAuditInput(input)
  const level = input.outcome === 'denied' ? 'warn' : input.outcome === 'failure' ? 'error' : 'info'
  log[level]({
    operation: input.action,
    audit,
    ...extra,
  })
}
