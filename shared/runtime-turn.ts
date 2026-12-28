// The only durable, client-visible envelope for a short interactive turn.
// Kind and progress are controlled vocabularies owned by the adapter.
export type TurnStatus<Kind extends string=string,Step extends string=string>={
  id:string;kind:Kind;step:Step|'accepted';updatedAt:number
  state:'running'|'done'|'stopped'|'failed'|'interrupted'
}
