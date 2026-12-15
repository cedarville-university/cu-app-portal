// Only retain the operation, status and a validated correlation ID. Graph bodies
// and request URLs may contain tenant data and must not reach logs.
export class McpGraphError extends Error {
  readonly requestId: string | null;

  constructor(readonly operation: string, readonly status: number, requestId: string | null) {
    super(`MCP identity provider action required (HTTP ${status}).`);
    this.requestId = requestId && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId) ? requestId : null;
  }
}
