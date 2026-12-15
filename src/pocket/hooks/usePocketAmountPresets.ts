import {useEffect,useRef,useState} from 'react'
import {pocketPercentage} from '../lib/pocketAmountPresets'

export default function usePocketAmountPresets({balance,decimals,scope,value,disabled,maxDisabled=false,onChange,maximum}:{balance:string|number|null|undefined;decimals:number;scope:string;value:string;disabled:boolean;maxDisabled?:boolean;onChange(value:string):void;maximum():Promise<string>}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),active=useRef(0),live=useRef('')
 const key=[scope,value,balance,disabled].join(':');live.current=key
 useEffect(()=>{active.current++;setBusy(false);setError('')},[key])
 useEffect(()=>()=>{active.current++},[])
 async function select(percent:number){
  if(disabled||balance==null||Number(balance)<=0||(percent===100&&(busy||maxDisabled)))return
  const version=++active.current,expected=key;setError('')
  if(percent!==100){setBusy(false);const next=pocketPercentage(balance,decimals,percent);if(next!==value)onChange(next);return}
  setBusy(true)
  try{const amount=await maximum();if(version===active.current&&live.current===expected&&amount!==value)onChange(amount)}
  catch(error){if(version===active.current&&live.current===expected)setError(error instanceof Error?error.message:'Amount unavailable.')}
  finally{if(version===active.current)setBusy(false)}
 }
 return {busy,error,clearError:()=>setError(''),disabled:disabled||balance==null||Number(balance)<=0,maxDisabled,select}
}
