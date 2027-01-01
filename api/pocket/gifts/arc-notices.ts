type Push=typeof import('../push-devices.js').sendPocketPush
type DB={query(sql:string,values?:unknown[]):Promise<{rows:any[]}>}
const messages={
 opened:['Cash gift opened','Your recipient opened your cash gift.'],
 funded:['You received a cash gift','Open Pocket to see your gift.'],
 claimed:['Cash gift claimed','A recipient claimed your cash gift.'],
 refunded:['Gift refund received','Unclaimed funds returned to your Arc wallet.'],
 returned:['Cash gift returned','Your gift could not be delivered. The funds are in your Arc wallet.']
} as const

// Run from the existing worker after settlement. Do not send codes or amounts via push.
export async function drainArcNotices(db:DB,send:Push,escrow:string,now=Math.floor(Date.now()/1000)){
 const leased=await db.query(`WITH batch AS (
   SELECT n.tx,n.idx,n.owner_id,r.state,r.record #>> '{bound,plan,expiry}' AS expiry
   FROM pocket_arc_gift_notices n JOIN pocket_arc_gift_reviews r ON r.id=n.gift
   WHERE r.record->>'escrow'=$2 AND n.delivered_at IS NULL AND NOT n.skipped AND n.attempts<5 AND n.due<=$1
   ORDER BY n.due,n.tx,n.idx LIMIT 8 FOR UPDATE OF n SKIP LOCKED
 ) UPDATE pocket_arc_gift_notices n SET attempts=n.attempts+1,due=$1::bigint+180
 FROM batch b WHERE (n.tx,n.idx,n.owner_id)=(b.tx,b.idx,b.owner_id)
 RETURNING n.*,b.state,b.expiry`,[now,escrow])
 await Promise.all(leased.rows.map(async row=>{
   const message=messages[row.kind as keyof typeof messages]
   const skip=!message||(row.kind==='opened'&&row.state!=='funded')||(row.kind==='funded'&&(row.state!=='funded'||!(Number(row.expiry)>now)))
   let delivered=false
   if(!skip){
     try{
       delivered=await send(row.owner_id,'cash-gift:'+row.tx+':'+row.idx,
         {title:message[0],body:message[1],path:'/gifts/cash'})
     }catch{/* Retry with the same push event ID. */}
   }
   await db.query(`UPDATE pocket_arc_gift_notices SET skipped=$1,
     delivered_at=CASE WHEN $2 THEN CURRENT_TIMESTAMP ELSE NULL END,due=$3
     WHERE tx=$4 AND idx=$5 AND owner_id=$6 AND attempts=$7 AND delivered_at IS NULL`,
     [skip,delivered,now+30*2**(row.attempts-1),row.tx,row.idx,row.owner_id,row.attempts])
 }))
 return leased.rows.length
}
