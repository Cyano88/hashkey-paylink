import {MoneyText,MoneyAmount} from '../components/MoneyText'
import {BrandAttribution} from '../components/BrandAttribution'
import {formatPocketPaymentAmount} from '../pocket/lib/pocketMoney'
import {useEffect,useState} from 'react'
import {useNavigate} from 'react-router-dom'
import {merchantOrderCopy} from '../components/MerchantOrderStatus'
import {foodMenu} from '../lib/foodDemo'
import '../pocket/pocketTheme.css'
import './food-demo.css'
function savedBasket(){
 try{const saved=JSON.parse(sessionStorage.getItem('lunchroom.basket')||'null');const cart:Record<string,number>={};for(const meal of foodMenu){const quantity=saved?.cart?.[meal.id];if(Number.isInteger(quantity)&&quantity>0&&quantity<=5)cart[meal.id]=quantity}return{cart,screen:saved?.screen==='review'&&Object.keys(cart).length?'review' as const:'menu' as const}}catch{return{cart:{},screen:'menu' as const}}
}
export default function FoodDemoPage(){
 const navigate=useNavigate()
 const [cart,setCart]=useState<Record<string,number>>(()=>savedBasket().cart),[screen,setScreen]=useState<'menu'|'review'|'order'>(()=>new URLSearchParams(location.search).has('order')?'order':new URLSearchParams(location.search).get('menu')==='1'?'menu':savedBasket().screen),[live,setLive]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[order,setOrder]=useState<any>(null)
 const [menu,setMenu]=useState<Array<Omit<(typeof foodMenu)[number],'cents'>&{cents:number}>>([...foodMenu]),[currency,setCurrency]=useState(''),[quoteId,setQuoteId]=useState<string>(),[quoteExpiresAt,setQuoteExpiresAt]=useState<number>()
 const money=(cents:number)=>currency?new Intl.NumberFormat('en-NG',{style:'currency',currencyDisplay:'code',currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(cents/100):<span aria-label="Loading price" className="inline-block h-5 w-20 animate-pulse rounded bg-gray-200"/>
 const lines=menu.filter(m=>cart[m.id]).map(m=>({...m,quantity:cart[m.id]})),total=lines.reduce((sum,m)=>sum+m.cents*m.quantity,0),count=lines.reduce((sum,m)=>sum+m.quantity,0)
 useEffect(()=>{if(screen!=='order')try{sessionStorage.setItem('lunchroom.basket',JSON.stringify({cart,screen}))}catch{}},[cart,screen])
 const orderCopy=merchantOrderCopy(order?.status)
 const orderId=new URLSearchParams(location.search).get('order')
 const [acceptedAssets,setAcceptedAssets]=useState<string[]>([])
 const [menuLoading,setMenuLoading]=useState(true)
 const acceptedCopy=acceptedAssets.length>1?'Stablecoins accepted.':acceptedAssets.includes('USDC')?'USDC accepted.':''
 useEffect(()=>{window.scrollTo(0,0)},[screen])
 async function checkOrder(){if(!orderId)return;setBusy(true);try{const r=await fetch('/api/demo/food/orders?id='+encodeURIComponent(orderId),{cache:'no-store'}),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Cannot check this order.');setOrder(d.order);if(['paid','expired'].includes(d.order?.status))sessionStorage.removeItem('lunchroom.order');setScreen('order');setError('')}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function loadMenu(){setMenuLoading(true);try{const r=await fetch('/api/demo/food/orders',{cache:'no-store'}),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Menu prices are unavailable.');setMenu(d.menu);setCurrency(d.currency||'USD');setQuoteId(d.quoteId);setQuoteExpiresAt(d.quoteExpiresAt);setLive(d.liveEnabled===true);setAcceptedAssets(d.acceptedAssets||[]);setError('');return true}catch(e){setLive(false);setError((e as Error).message);return false}finally{setMenuLoading(false)}}
 useEffect(()=>{void loadMenu();if(orderId){setScreen('order');void checkOrder()}},[])
 async function pay(){setBusy(true);setError('');try{if(quoteExpiresAt&&quoteExpiresAt<=Date.now()){if(!await loadMenu())throw Error('Prices could not be refreshed. Try again.');throw Error('Prices refreshed. Review your total before continuing.')} const items=lines.map(m=>({id:m.id,quantity:m.quantity})),fingerprint=JSON.stringify(items);let saved;try{saved=JSON.parse(sessionStorage.getItem('lunchroom.order')||'null')}catch{}
 let requestId=saved?.fingerprint===fingerprint?saved.requestId:crypto.randomUUID().replace(/-/g,'');
 if(saved?.requestId===requestId){
  const statusResponse=await fetch('/api/demo/food/orders?id='+encodeURIComponent(requestId),{cache:'no-store'}),statusData=await statusResponse.json();
  if(statusResponse.status!==404){
   if(!statusResponse.ok||!statusData.ok||statusData.order?.id!==requestId)throw Error(statusData.error||'Cannot check your previous order. Try again.');
   if(statusData.order.status==='expired')requestId=crypto.randomUUID().replace(/-/g,'');
   else if(['paid','processing','failed'].includes(statusData.order.status)){setOrder(statusData.order);setScreen('order');navigate('/launchroom?order='+requestId);return}
  }
 }
 sessionStorage.setItem('lunchroom.order',JSON.stringify({fingerprint,requestId,createdAt:saved?.requestId===requestId?saved.createdAt:Date.now()}));const r=await fetch('/api/demo/food/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'prepare',items,requestId,quoteId})}),d=await r.json();if(!r.ok||!d.ok||!/^\/pay\/c\/(?:chk_[a-zA-Z0-9]{8,40}|chk[bxs]_[a-f0-9]{24})(?:\?attempt=[a-zA-Z0-9_-]+)?$/.test(d.checkoutUrl))throw Error(d.error||'Unable to open payment.');navigate(d.checkoutUrl)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <main className="food-demo"><div className="food-demo-inner">
 <header className="food-header"><a href="/launchroom" className="food-logo"><span aria-hidden="true">&#10035;</span> lunchroom<span className="food-dot">.</span></a></header>
 {screen==='menu'?<><section className="food-hero"><h1>Menu</h1><p>Select items for your order.</p></section>
 {error&&<p role="alert" className="food-error">{error} <button onClick={()=>void loadMenu()}>Refresh prices</button></p>}<div className="food-menu-layout"><section aria-label="Menu"><div className="food-section-title"><h2>Meals</h2><span>3 items</span></div><div className="food-menu">{menu.map(meal=><article className="food-meal" key={meal.id}><div className="food-art" style={{background:meal.color}} aria-hidden="true"><span>{meal.emoji}</span></div><div className="food-meal-copy"><h3>{meal.name}</h3><p>{meal.description}</p><strong>{money(meal.cents)}</strong></div><div className="food-quantity">{cart[meal.id]>0&&<><button aria-label={'Remove '+meal.name} onClick={()=>setCart({...cart,[meal.id]:Math.max(0,cart[meal.id]-1)})}>-</button><span aria-label={'Quantity '+meal.name}>{cart[meal.id]}</span></>}<button disabled={cart[meal.id]>=5} aria-label={'Add '+meal.name} onClick={()=>setCart({...cart,[meal.id]:(cart[meal.id]||0)+1})}>+</button></div></article>)}</div></section>
 <aside className="food-basket"><p className="food-eyebrow">YOUR ORDER</p><h2>{count?count+' item'+(count===1?'':'s')+' selected':'Your basket is empty'}</h2><div className="food-basket-lines">{lines.map(m=><p key={m.id}><span>{m.quantity}   {m.name}</span><b>{money(m.cents*m.quantity)}</b></p>)}</div><div className="food-total"><span>Total</span><strong>{money(total)}</strong></div><button className="food-primary" disabled={!count||!currency} onClick={()=>setScreen('review')}>Continue <span aria-hidden="true">&#8594;</span></button><p className="food-fine">{acceptedCopy}</p></aside></div></>:
 screen==='review'?<section className="food-payment"><button className="food-back" onClick={()=>{setScreen('menu');setError('')}}>&larr; Back to menu</button><p className="food-eyebrow">YOUR ORDER</p><h1>Review order</h1><div className="food-order-lines">{lines.map(m=><p key={m.id}><span>{m.quantity}   {m.name}</span><strong>{money(m.cents*m.quantity)}</strong></p>)}<div className="food-total"><span>Total</span><strong>{money(total)}</strong></div></div><p className="food-fine">{acceptedCopy}</p>{menuLoading?<p role="status" className="food-notice">Loading prices...</p>:!live&&<p className="food-notice">Payments are currently unavailable.</p>}{error&&<p role="alert" className="food-error">{error} {!live&&<button onClick={()=>void loadMenu()}>Refresh prices</button>}</p>}<button className="food-primary" disabled={busy||menuLoading||!count||!live} onClick={()=>void pay()}>{busy?'Opening checkout...':'Checkout'}<span aria-hidden="true">&#8594;</span></button></section>:
 <section className="food-payment food-complete"><div className="food-success-mark">{order?.status==='paid'?'\u2713':' '}</div><p className="food-eyebrow">{order?.status==='paid'?'PAYMENT RECEIVED':'PAYMENT STATUS'}</p><h1>{orderCopy.title}</h1>{order?.status==='paid'?<p>{order.orderPrice&&<><strong>{new Intl.NumberFormat('en-NG',{style:'currency',currencyDisplay:'code',currency:'NGN'}).format(Number(order.orderPrice.amount))}</strong><br/></>}<MoneyAmount currency={order.asset} amount={formatPocketPaymentAmount(Number(order.amount))}/> paid{order.network?' on '+(({celo:'Celo',base:'Base',arbitrum:'Arbitrum',arc:'Arc',xlayer:'X Layer',bsc:'BNB Chain',solana:'Solana',ethereum:'Ethereum',polygon:'Polygon'} as Record<string,string>)[order.network]||order.network):''}.<br/>Order #{order.id.slice(0,6).toUpperCase()}</p>:<p>{orderCopy.detail}</p>}{error&&<p role="alert" className="food-error">{error}</p>}{order?.status==='paid'&&/^\/receipt\/[a-zA-Z0-9_.-]+$/.test(order.receiptUrl||'')&&<button className="food-primary" onClick={()=>navigate(order.receiptUrl)}>View receipt</button>}<button className="food-primary" disabled={busy} onClick={()=>{if(['paid','expired'].includes(order?.status)){sessionStorage.removeItem('lunchroom.order');setScreen('menu');setOrder(null);if(order?.status==='paid')setCart({});navigate('/launchroom')}else if(order?.status==='pending'&&/^\/pay\/c\//.test(order.checkoutUrl||''))navigate(order.checkoutUrl);else void checkOrder()}}>{busy?'Checking…':orderCopy.action}</button></section>}
 <footer className="food-footer"><BrandAttribution /></footer>
 </div></main>
}

