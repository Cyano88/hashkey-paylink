import assert from 'node:assert/strict'
import {inspectBitcoinOrder} from '../api/pocket/world-predictions.ts'

const fetchBeforeTest = globalThis.fetch
const keyBeforeTest = process.env.WORLD_API_KEY
process.env.WORLD_API_KEY = 'fixture'
try {
  for (const [status, message, expectedCode] of [
    [400, 'amount too small', 'amount_too_small'],
    [422, 'AmountTooSmall', 'amount_too_small'],
    [400, 'route_not_found', 'route_not_found'],
    [503, 'upstream timeout', undefined],
    [400, 'invalid mint', undefined],
  ]) {
    globalThis.fetch = async () => Response.json({message}, {status})
    const market = {up: 'fixture', closesAt: Date.now() / 1000 + 3600}
    await assert.rejects(inspectBitcoinOrder(market, 'up', '1'), error => {
      assert.equal(error.code, expectedCode)
      assert.equal(error.status, expectedCode ? 422 : undefined)
      return true
    })
    console.log('PASS', status, message)
  }
} finally {
  globalThis.fetch = fetchBeforeTest
  if (keyBeforeTest === undefined) delete process.env.WORLD_API_KEY
  else process.env.WORLD_API_KEY = keyBeforeTest
}
