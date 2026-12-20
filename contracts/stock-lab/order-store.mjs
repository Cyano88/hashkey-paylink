import {randomUUID} from 'node:crypto'

// Keep the review across restarts. Never persist the customer's signature or session.
export function cashStockOrders(query){
 let ready
 async function sql(text,args){
  ready??=query(`CREATE TABLE IF NOT EXISTS pocket_stock_cash_reviews_v1 (
   id uuid PRIMARY KEY, owner text NOT NULL, review jsonb NOT NULL,
   transfer_hash text UNIQUE NOT NULL, transfer_id text UNIQUE,
   deadline timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`,[]).catch(e=>{ready=undefined;throw e})
  await ready
  return (await query(text,args)).rows
 }
 async function save(owner,saved){
  if(!owner||owner!==saved.owner)throw Error('Review unavailable')
  const {id,proof,transferHash,limit,height,digest}=saved
  const {symbol,inputUnits,expectedOutputUnits,minimumOutputUnits,wallet,source,chain,salt,deadline}=saved.order
  const order={symbol,inputUnits,expectedOutputUnits,minimumOutputUnits,wallet,source,chain,salt,deadline}
  const json=JSON.stringify({owner,order,id,proof,transferHash,limit,height,digest})
  const [row]=await sql(`INSERT INTO pocket_stock_cash_reviews_v1(id,owner,review,transfer_hash,deadline)
    SELECT $1::uuid,$2,$3::jsonb,$4,to_timestamp($5) WHERE to_timestamp($5)>clock_timestamp()
    RETURNING id`,[randomUUID(),owner,json,transferHash,deadline])
  return row?.id
 }
 async function read(owner,id){
  const [row]=await sql('SELECT review FROM pocket_stock_cash_reviews_v1 WHERE id=$1 AND owner=$2',[id,owner])
  return row?.review
 }
 async function recordTransfer(owner,id,ref){
  const rows=await sql(`UPDATE pocket_stock_cash_reviews_v1 SET transfer_id=$3
    WHERE id=$1 AND owner=$2 AND (transfer_id IS NULL OR transfer_id=$3) RETURNING id`,[id,owner,ref])
  if(rows.length!==1)throw Error('Check transfer')
 }
 return {save,read,recordTransfer}
}
