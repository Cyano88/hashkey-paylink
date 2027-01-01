export function pocketPredictionWindow(open:number,close:number){
  const start=new Date(open*1000),end=new Date(close*1000)
  const date=(value:Date)=>new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short'}).format(value)
  const time=(value:Date)=>new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(value)
  const zone=new Intl.DateTimeFormat(undefined,{timeZoneName:'short'}).formatToParts(end).find(part=>part.type==='timeZoneName')?.value||''
  const sameDate=start.getFullYear()===end.getFullYear()&&start.getMonth()===end.getMonth()&&start.getDate()===end.getDate()
  return sameDate?`${date(start)} \u00b7 ${time(start)}\u2013${time(end)} ${zone}`:`${date(start)} ${time(start)}\u2013${date(end)} ${time(end)} ${zone}`
}
