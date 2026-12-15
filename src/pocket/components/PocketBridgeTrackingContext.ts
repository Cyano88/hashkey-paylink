import {createContext} from 'react'
export type PocketBridgeReview={highNetworkFee?:boolean;estimatedFeeCelo?:string;walletGas?:boolean;inputUsdPrice?:number;receive:string;receiveUsdValue?:number;fee:string;combinedFee?:string;providerFee?:string;providerFeeUsd?:number;nativeFee?:string;nativeFeeAsset?:'CELO';conversion?:{from:string;via:'USDC'};total?:string;minimumReceive?:string;expiresAt?:number}
export type PocketBridgeTracking={selectionKey?:string;asset?:string;destinationAsset?:string;quote?:PocketBridgeReview;cashFunding?:boolean;progressScreen?:boolean;submitted?:boolean;dismiss?():void;awaitingApproval?:boolean;requiresWalletSession?:boolean;message?:string;label:string;amount:string;source:string;destination:string;finished?:boolean;retryAvailable?:boolean;retry?():void;cancel?():Promise<unknown>|unknown;busy?:boolean;error?:string}
export const PocketBridgeTrackingContext=createContext<PocketBridgeTracking|null>(null)
export const POCKET_BRIDGE_PENDING_DELAY_MS=60_000
