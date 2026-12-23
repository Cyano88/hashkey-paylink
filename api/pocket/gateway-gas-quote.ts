// The exact batch must have been simulated with this reimbursement.
// Accept a decrease of at most 1% (one-unit floor), capped at 0.0001 USDC.
// Never increase the quoted fee or accept a batch with uncovered gas.
export function coversDepositGas(quoted:bigint,estimated:bigint){
 const delta=quoted-estimated
 return estimated>0n&&delta>=0n&&delta<=100n&&(delta<=1n||delta*100n<=estimated)
}
