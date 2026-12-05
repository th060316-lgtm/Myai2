/**
 * Independent fixture stub for MiniMax intelligence-provider contract (03).
 * Not the real MiniMax body. Used so Grok can test listOperations/execute without waiting.
 */
export function createIntelligenceProvider(host) {
  const ops = [
    { id: "document.ingest", description: "Ingest document (stub)", inputSchema: { type: "object", properties: { path: { type: "string" } } }, mode: "local_write", requirements: "fixture" },
    { id: "document.analyze", description: "Analyze document (stub)", inputSchema: { type: "object", properties: { path: { type: "string" }, query: { type: "string" } } }, mode: "local_compute", requirements: "fixture" },
    { id: "model.inventory", description: "List local models (stub)", inputSchema: { type: "object" }, mode: "read", requirements: "fixture" },
    { id: "model.chat", description: "Chat completion (stub)", inputSchema: { type: "object", properties: { messages: { type: "array" } } }, mode: "local_compute", requirements: "fixture" },
    { id: "learning.reassess", description: "Reassess decision path (stub)", inputSchema: { type: "object", properties: { decisionId: { type: "string" } } }, mode: "local_compute", requirements: "fixture" }
  ];
  return {
    async listOperations() { return ops; },
    async execute({ operationId, input, context, signal }) {
      const op = ops.find(o => o.id === operationId);
      if (!op) return { status: "FAILED", result: null, evidence: { reason: "unknown operation" }, artifacts: [], unresolved: ["operationId"], resume: null };
      if (signal?.aborted) return { status: "FAILED", result: null, evidence: { reason: "aborted" }, artifacts: [], unresolved: [], resume: null };
      // Host authorize
      if (host?.authorize) {
        const auth = await host.authorize({ operationId, input, context });
        if (!auth?.allowed) return { status: "BLOCKED", result: null, evidence: { reason: auth.reason || "not allowed" }, artifacts: [], unresolved: [], resume: null };
      }
      const evidenceId = host?.recordEvidence ? await host.recordEvidence({ operationId, input, at: new Date().toISOString(), kind: "stub" }) : "stub-ev";
      return {
        status: "SUCCEEDED",
        result: { operationId, echo: input, note: "stub-not-real-minimax" },
        evidence: { id: evidenceId, source: "fixture-stub", claims: "not verified against real model" },
        artifacts: [],
        unresolved: [],
        resume: null
      };
    }
  };
}
