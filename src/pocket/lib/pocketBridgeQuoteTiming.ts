// Coalesce keypad input without delaying every bridge estimate by nearly half a second.
export const POCKET_BRIDGE_QUOTE_DEBOUNCE_MS = 200

// Once a review is open, retain only the dispatch safety window.
// The longer preview freshness window must not invalidate a reviewed quote.
export const POCKET_BRIDGE_SUBMISSION_WINDOW_MS = 5_000
