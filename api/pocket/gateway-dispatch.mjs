// Local-only sentinel. An HTTP response or a transport failure cannot produce this value.
export const expiredBeforeDispatch = Symbol('expired before Gateway dispatch')
