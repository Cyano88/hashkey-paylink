import { marketPulse, pulseMetrics } from '../../api/pocket/market-pulse.ts'
import { rankStocks, stockVolumes } from '../../api/pocket/xstocks-volume.ts'

if (process.argv.includes('--live')) {
  if (!process.env.COINGECKO_PRO_API_KEY?.trim()) {
    console.error('Provide COINGECKO_PRO_API_KEY in your local .env or omit --live.')
    process.exitCode = 1
  } else {
    console.log('Live data provided by CoinGecko — https://www.coingecko.com/en/api')
    const [sol, stocks] = await Promise.allSettled([marketPulse('SOL'), stockVolumes()])
    if (sol.status === 'fulfilled') {
      const { time, price, five, hourly, daily, typical, volatility, volume, volumeChange } = sol.value
      console.table({ asOf: new Date(time).toISOString(), solUsd: price, fiveMinutePct: five,
        hourPct: hourly, dayPct: daily, typicalFiveMinuteUsd: typical, volatility,
        volumeUsd: volume, volumeChangePct: volumeChange })
    } else {
      console.error('Fresh SOL history unavailable. Check key access and provider availability.')
      process.exitCode = 1
    }
    if (stocks.status === 'fulfilled' && stocks.value.length >= 2) console.table(stocks.value)
    else {
      console.error('Insufficient fresh stock-token volume data.')
      process.exitCode = 1
    }
  }
} else {
  console.log('Offline example — synthetic prices and volumes. No network or wallet access.')
  const now = Date.UTC(2026, 11, 15, 12)
  const samples = Array.from({length: 289}, (_, i) => [
    now - (288 - i) * 300000, 100 + Math.sin(i / 3) * (i > 276 ? 3 : 0.5)
  ])
  const {typical, volatility} = pulseMetrics(samples)
  console.table({typicalFiveMinuteUsd: typical, volatility})
  const last_updated = new Date(now).toISOString()
  console.table(rankStocks([
    {id: 'apple-xstock', symbol: 'aaplx', total_volume: 2500, last_updated},
    {id: 'nvidia-xstock', symbol: 'nvdax', total_volume: 4000, last_updated}
  ], now))
}
