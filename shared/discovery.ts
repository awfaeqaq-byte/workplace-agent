// Persist the reference used when a change was first noticed. A rolling
// baseline must not silently redefine an unresolved incident as normal.
export type DiscoverySignal={
  group:string; groupBy:string; field:string; unit:string; dimension:string
  state:'adverse'|'opportunity'|'unusual'|'recovered'|'missing'
  original:'adverse'|'opportunity'|'unusual'
  value:number; baseline:number; spread:number; count:number; direction:1|-1
  basis:'rows'|'runs'; trend?:boolean
}

// These are record ordinals within a source, not CSV line numbers. Store the
// decision, never arbitrary remarks or supplier contact details.
export type QuoteCheck={
  source:number; record?:number; value?:number; currency?:'元'|'美元'
  state:'used'|'alternative'|'excluded'|'unresolved'
  detail:string; validTo?:string
}

export type Economics={
  group:string; currency:'元'|'美元'
  mode:'partial'|'optimistic'|'estimate'
  missing:string[]; workings:string[]; conclusion:string
  netInvestment?:number; monthlySavings?:number; paybackMonths?:number
  annualDifference?:number; breakEvenPrice?:number
  rejectedQuotes?:string[]; quoteIssue?:string
  quoteChecks?:QuoteCheck[]
  // Owner-only aggregate costs, before rounding monthly amounts converted
  // from yearly charges. Older snapshots lack this optional basis.
  costBasis?:{at:string;keepMonthly:number;replacementMonthly:number;replacementNet:number}
}

// Local-only equipment review. Department handoffs have an explicit allowlist.
// Identity is independent of row order. A device price is never a group key.
export type EquipmentReviewItem={
  id:string; group:string; record:number; rows:number; observedOn?:string; period?:string
  dimensions:string[]; evidence:string[]; gaps:string[]; action:string; revisionNote?:string
  quoteState:'dated'|'conditional'|'blocked'|'conflict'|'missing'; quoteKey?:string
  economics:Economics
}
export type EquipmentReview={
  groupBy:string; total:number; omitted:number; invalidRows:number; costReview?:boolean
  focusId:string; firstIds:string[]; reason:string; items:EquipmentReviewItem[]
}

export type Discovery={
  crm?:import('./research-crm.ts').CrmInsight
  equipmentReview?:EquipmentReview
  summary:string; key:string; priority:'urgent'|'review'|'quiet'
  search?:string
  evidence:string[]; counter:string[]; next:string[]
  signals:DiscoverySignal[]; economics?:Economics
}
