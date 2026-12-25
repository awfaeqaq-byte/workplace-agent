/** The server always projects a flow for the current demonstration session. */
export type FlowProps<T = any> = {
  data: T
  send: (cmd: Record<string, unknown>, afterSuccess?: () => void) => Promise<void>
  switchActor: (actor: string) => Promise<void>
  ask?: (desk:'personal'|'sales',text:string) => Promise<{answer:string;basis:string[];options?:string[]}>
  chatHref?: string
  busy: boolean
  actor: string
}

export const people = {
  director: ['演示员','全流程演练'],
  lin: ['林岚','销售经办人'],
  legal: ['许宁','法务经办人'],
  finance: ['财务专员','财务核查'],
  buyer: ['周恺','采购经办人'],
  approver: ['审批员','账期审批'],
  zhou: ['周昕','东区主管'],
  chen: ['陈远','移交接收人'],
  head: ['陈航','销售总监'],
  boss: ['总经理','经营汇总'],
  status: ['受限经办人','仅核查状态'],
  guest: ['其他部门','无共享范围'],
} as const

export type Actor = keyof typeof people
