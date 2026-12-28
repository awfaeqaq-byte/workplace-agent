// Public health is deliberately coarse. Signed-in users can inspect the
// scheduler states, never identities, run counts, timestamps or error text.
export const schedulerNames={
  live:'主动调查',handoff:'岗位协作',files:'文件监测',studio:'执行队列',
  watches:'持续复算',companion:'记忆整理',notices:'个人提醒',events:'进度通知',bridge:'企业回执核对'
}
export type Scheduler=keyof typeof schedulerNames
export type SchedulerCheck={id:Scheduler;state:'starting'|'ok'|'retrying'|'delayed'|'unavailable'}
export type RuntimeState='starting'|'ready'|'degraded'
export type RuntimeReport={state:RuntimeState;checks:SchedulerCheck[]}
