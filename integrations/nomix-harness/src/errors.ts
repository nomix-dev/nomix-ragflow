/** A server-side transport/native API error, never an Agent tool error. */
export class RagFlowApiError extends Error {
  readonly status: number
  readonly code: string | number
  readonly uploadedDocumentIds?: readonly string[]
  /** Untrusted native response for server-side diagnostics. Excluded from logs and JSON serialization by default. */
  declare readonly details?: unknown
  constructor(code: string | number, status = 0, details?: { response?: unknown; uploadedDocumentIds?: readonly string[] }) {
    // Native error text can contain provider IDs, URLs, credentials or document
    // content. Keep this exception safe; callers retain code/status for policy.
    super(`RAGFlow request failed (${code}).`)
    this.name = 'RagFlowApiError'
    this.code = code
    this.status = status
    if (details?.response !== undefined) Object.defineProperty(this, 'details', { value: details.response })
    this.uploadedDocumentIds = details?.uploadedDocumentIds
  }
}
