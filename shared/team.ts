import type {Actor} from './flows.ts'
export const teamRoles=['boss','lin','legal','buyer','finance','approver','zhou','chen','head'] as const satisfies readonly Actor[]
export type TeamRole=typeof teamRoles[number]
export type TeamIdentity={name:string;owner:boolean;device:string;expiresAt:string;secure:boolean}
export type TeamDevice={id:string;name:string;actor:TeamRole;createdAt:string;expiresAt:string}
export type TeamInvitation={id:string;actor:TeamRole;kind:'invite'|'pair';expiresAt:string}
export type TeamView={tenant?:string;devices:TeamDevice[];invites:TeamInvitation[];retired:TeamRole[];hasRecovery:boolean}
export type TeamAction=
  | {op:'create';name:string;actor:TeamRole;label:string}
  | {op:'join';code:string;label:string}
  | {op:'invite';actor:TeamRole;restore?:boolean}
  | {op:'pair'|'recovery'|'clear'}
  | {op:'revoke'|'cancel';id:string}
  | {op:'logout';allowLoss?:boolean}
export type TeamResult={code?:string;grant?:TeamInvitation;reload?:boolean}
