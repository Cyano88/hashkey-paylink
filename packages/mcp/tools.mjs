import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'
export class SandboxError extends Error {}
export function sandboxTools({request,SANDBOX_ASSETS,portal,renderGuide=false}){
const id=z.string().regex(/^test_chk_[a-f0-9]{32}$/)
const decimal=z.string().regex(/^\d+(\.\d{1,6})?$/)
const channel=z.enum(['xpay','link','api','marketplace'])
const payout=z.enum(['reserved','settled','failed'])
const outcome=z.enum(['processing','paid','failed','expired'])
const payment=z.object({id,environment:z.literal('test'),simulated:z.literal(true),amount:decimal,
 network:z.enum(Object.keys(SANDBOX_ASSETS)),asset:z.enum(['USDC','USDT']),status:z.enum(['pending',...outcome.options]),
 business:z.object({channel,commissionBps:z.number(),fee:decimal,total:decimal,stage:z.enum(['unfunded','pending','available']),payout:payout.optional(),
 balances:z.array(z.object({role:z.enum(['merchant','commission']),pending:decimal,available:decimal,reserved:decimal.optional(),paid:decimal.optional()}))}).optional()})
async function ready(){
 if(portal&&(await request({view:'capabilities'})).businessSimulation!==1)throw new SandboxError('This portal does not yet support business simulation. Use local mode.')
}
async function run(body,query={}){
 if(body?.action==='create-checkout'&&body.channel)await ready()
 const result=payment.parse((await request(query,body,body?.reference)).checkout)
 if((query.id||body?.id||result.id)!==result.id)throw Error()
 return result
}
const server=new McpServer({name:'hashpaylink',version:'0.1.0'},{instructions:'Simulated payments only. Start with get_started. Never request credentials in chat.'})
function tool(name,description,shape,readOnlyHint,fn){
 server.registerTool(name,{description,inputSchema:z.strictObject(shape),annotations:{readOnlyHint,destructiveHint:false,openWorldHint:portal}},async args=>{
  try{
   const data=await fn(args)
   return {structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]}
  }catch(error){
   return {isError:true,content:[{type:'text',text:error instanceof SandboxError?error.message:'Sandbox response unavailable. Check status before retrying.'}]}
  }
 })
}
tool('get_started','Check sandbox connection and supported routes.',{},true,async()=>{
 await ready()
 return {mode:portal?'portal':'local session',simulated:true,networks:SANDBOX_ASSETS,business:'Base USDC only',
  docs:'https://docs.hashpaylink.com',steps:['Create a test payment with a unique reference. Reuse it only for identical retries.','Simulate paid, then release business earnings.','Reserve a test withdrawal before settling or failing it.']}
})
tool('create_test_payment','Create a simulated checkout. Omit channel for generic checkout. Only marketplace accepts commissionBps.',{
 title:z.string().trim().min(1).max(100),reference:z.string().trim().min(1).max(100),
 amount:z.string().regex(/^\d{1,7}(\.\d{1,6})?$/),network:z.enum(Object.keys(SANDBOX_ASSETS)).default('base'),
 asset:z.enum(['USDC','USDT']).default('USDC'),channel:channel.optional(),commissionBps:z.number().int().min(0).max(9999).optional()
},false,args=>run({...args,action:'create-checkout'}))
tool('get_test_payment','Read one simulated checkout.',{id},true,args=>run(undefined,args))
tool('simulate_payment','Set a simulated payment outcome.',{id,status:outcome},false,args=>run({...args,action:'simulate'}))
tool('release_earnings','Release paid test business earnings.',{id},false,args=>run({...args,action:'release'}))
tool('simulate_withdrawal','Reserve, settle or fail a simulated withdrawal.',{id,status:payout},false,args=>run({...args,action:'simulate-withdrawal'}))
if(renderGuide)tool('prepare_render_setup','Generate owner instructions only. No production data access or changes. Never request a token. Use public project and service IDs only.',{
 projectId:z.string().regex(/^dev_[a-z0-9]{8,64}$/i),serviceId:z.string().regex(/^srv-[a-z0-9]{8,40}$/),
 allowCreate:z.boolean().default(false),days:z.number().int().min(1).max(30).default(30)
},true,async({projectId,serviceId,allowCreate,days})=>{
 const scopes='checkout:read'+(allowCreate?',checkout:create':'')
 return {mode:'instructions',productionChanged:false,variable:'HASHPAYLINK_API_KEY',
  prerequisite:'Owner terminal with Hash PayLink CLI 0.4.0 and a separate Render credential in RENDER_API_KEY. Never paste credentials in chat.',
  authorize:'hashpaylink auth login --project '+projectId+' --scopes keys:manage,'+scopes,
  afterOwnerApproval:'hashpaylink auth complete',
  prepare:'hashpaylink hosting prepare --project '+projectId+' --service '+serviceId+' --backend --expires-in-days '+days+(allowCreate?' --allow-create':''),
  next:'Have the owner review the plan and run its apply command in their own terminal. No automatic overwrite, webhook changes or deployment.'}
})
return server
}
