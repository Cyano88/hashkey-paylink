// Only use before a challenge/signature was accepted. Uncertain sends stay in recovery.
export function isPocketQuoteRejection(reason: unknown): boolean {
  const error = reason as { message?: string; status?: number; submissionRejected?: boolean }
  return (error.status === 409 || error.submissionRejected === true) &&
    /(?:quote|estimate|swap details|swap costs|network fees).*(?:expired|changed)/i.test(error.message || '')
}
