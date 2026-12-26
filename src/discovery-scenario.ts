import type {Economics} from '../shared/discovery.ts'

export const horizons=[6,12,24] as const
export type Horizon=typeof horizons[number]
type Assumptions={netInvestment:number;monthlySavings:number}
export type Estimate=Assumptions&Pick<Economics,'currency'>

const cents=(amount:number)=>Math.round(amount*100)
const money=(amount:number)=>cents(amount)/100
// Two scenarios and up to 24 months of cash flows fit in exact integer cents.
const limit=Math.floor(Number.MAX_SAFE_INTEGER/64)/100
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=limit&&money(n)===n

export function asEstimate(econ:Economics|undefined):Estimate|undefined{
  if(econ?.mode!=='estimate'||econ.missing?.length!==0||econ.quoteIssue)return
  const {netInvestment,monthlySavings,currency}=econ
  if(!valid(netInvestment)||!valid(monthlySavings)||!['元','美元'].includes(currency))return
  return {netInvestment,monthlySavings,currency}
}

export function parseMoney(input:string){
  const text=input.trim().replace('−','-')
  if(!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(text))return
  const n=Number(text.replaceAll(',',''))
  return valid(n)?n:undefined
}

// The baseline is the cost of keeping the current equipment. Positive
// differences are savings. A later loss of an initial gain is not payback.
export function simulate(values:Assumptions,months:Horizon){
  const net=cents(values.netInvestment),monthly=cents(values.monthlySavings)
  const kind=net>0&&monthly>0?'payback':
    net<0&&monthly<0?'erosion':
    net===0&&monthly===0?'equal':
    net<=0&&monthly>=0?'immediate':'no-payback'
  return {
    start:net===0?0:-net/100,
    end:(monthly*months-net)/100,
    crossing:kind==='payback'||kind==='erosion'?net/monthly:undefined,
    kind
  }
}

export type Outcome=ReturnType<typeof simulate>

export function plotRange(a:Outcome,b:Outcome){
  const low=Math.min(0,a.start,a.end,b.start,b.end)
  const high=Math.max(0,a.start,a.end,b.start,b.end)
  const span=high-low||1
  const y=(amount:number)=>high===low?50-amount:10+80*((high-amount)/span)
  return {y,low,high}
}

// The range control is a shortcut around the report value. Direct entry
// also accepts a larger custom budget or an initially negative investment.
export function sliderBounds(original:number,reference:number){
  const size=Math.max(Math.abs(original),Math.abs(reference),0.01)
  const step=Math.max(0.01,10**Math.floor(Math.log10(size/25)))
  const span=Math.ceil(1.25*size/step)*step
  return {min:money(Math.max(-limit,original-span)),max:money(Math.min(limit,original+span)),step}
}
