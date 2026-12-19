import catalogue from './pocketBaseStocks.json'
const contracts=new Set(catalogue.map(t=>t.address))
export const isBaseShare=(address:string)=>contracts.has(address.toLowerCase())
export const featuredBaseSymbols=['NVDAc','AAPLc','TSLAc','MSFTc','GOOGLc','AMZNc','METAc','SPYc']
