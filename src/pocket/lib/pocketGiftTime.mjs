const terms = new Set([1, 3, 6, 12])

export function stockGiftDateSeconds([month, day, year], clock, timeZone) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock) || !timeZone ||
      ![month,day,year].every(Number.isInteger) || year<2000 || year>=2100) return []
  const [hour,minute]=clock.split(':').map(Number)
  const desired=Date.UTC(year,month-1,day,hour,minute)
  const date=new Date(desired)
  if(date.getUTCFullYear()!==year || date.getUTCMonth()!==month-1 || date.getUTCDate()!==day) return []
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'numeric',day:'numeric',
    hour:'numeric',minute:'numeric',hourCycle:'h23'})
  const wall=ms=>{
    const p=Object.fromEntries(fmt.formatToParts(ms).map(part=>[part.type,+part.value]))
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute)
  }
  const matches=new Set()
  for(const delta of [-86400000,0,86400000]){
    const guess=desired+delta
    const ms=desired+guess-wall(guess)
    if(wall(ms)===desired)matches.add(ms/1000)
  }
  return [...matches]
}

export function previewStockGiftUnlock(reviewedAtSeconds, months) {
  if (!terms.has(months) || !Number.isSafeInteger(reviewedAtSeconds) ||
      reviewedAtSeconds < 946684800 || reviewedAtSeconds >= 4102444800) {
    throw new RangeError('Invalid gift schedule')
  }
  return calendarMonths(reviewedAtSeconds,months)
}

function calendarMonths(reviewedAtSeconds,months){
  const date = new Date(reviewedAtSeconds * 1000)
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + months)
  if (date.getUTCFullYear() >= 2100) throw new RangeError('Invalid unlock year')
  const last = new Date(date.getTime())
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  date.setUTCDate(Math.min(day, last.getUTCDate()))
  return date.getTime() / 1000
}

export function stockGiftDuration(start,count,unit){
  if(!Number.isSafeInteger(count)||count<1)return 0
  const latest=previewStockGiftUnlock(start,12)
  if(unit==='month')return count<=12?calendarMonths(start,count):0
  const scale=new Map([['minute',60],['hour',3600],['day',86400],['week',604800]]).get(unit)
  const result=start+count*scale
  return Number.isSafeInteger(result)&&result<=latest?result:0
}
