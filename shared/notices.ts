import type {Area} from './today.ts'

export type NotificationChannel='mac'|'wecom'
export type NoticeItem={
  id:string;area:Area;title:string;detail:string;at:string;href:string;read:boolean
}
export type DeliveryStatus='waiting'|'accepted'|'retry'|'unknown'|'rejected'
export type NoticeChannel={
  enabled:boolean;available:boolean;status?:DeliveryStatus;at?:string
}
export type NoticeView={
  items:NoticeItem[];unread:number;quiet:boolean;version:string
  /** Unread scheduled reminders shown in the app while other notices are muted. */
  quietUnread?:number
  paging?:{page:number;pages:number;total:number}
  first?:NoticeItem
  channels:Record<NotificationChannel,NoticeChannel>
}
export type NoticeUpdate=
  | {op:'read';id:string}
  | {op:'enable';channel:NotificationChannel;version:string;confirmed:true;webhook?:string}
  | {op:'disable';channel:NotificationChannel;version:string}
