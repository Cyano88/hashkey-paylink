export function checkGatewaySignature(input:{owner:string;link:unknown;wallet:unknown;digest:string;signature:string},client:import('viem').PublicClient,chain:'base'|'arc'):Promise<boolean>
export function checkArcSignature(input:Parameters<typeof checkGatewaySignature>[0],client:import('viem').PublicClient):Promise<boolean>
