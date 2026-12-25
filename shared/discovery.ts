// Persist the reference used when a change was first noticed. A rolling
// baseline must not silently redefine an unresolved incident as normal.
export type DiscoverySignal={
  group:string; groupBy:string; field:string; unit:string; dimension:string
  state:'adverse'|'opportunity'|'unusual'|'recovered'|'missing'
  original:'adverse'|'opportunity'|'unusual'
  value:number; baseline:number; spread:number; count:number; direction:1|-1
  basis:'rows'|'runs'; trend?:boolean
}

export type Economics={
  group:string; currency:'元'|'美元'
  mode:'partial'|'optimistic'|'estimate'
  missing:string[]; workings:string[]; conclusion:string
  netInvestment?:number; monthlySavings?:number; paybackMonths?:number
  annualDifference?:number; breakEvenPrice?:number
  rejectedQuotes?:string[]; quoteIssue?:string
}

export type Discovery={
  crm?:import('./research-crm.ts').CrmInsight
  summary:string; key:string; priority:'urgent'|'review'|'quiet'
  search?:string
  evidence:string[]; counter:string[]; next:string[]
  signals:DiscoverySignal[]; economics?:Economics
}
