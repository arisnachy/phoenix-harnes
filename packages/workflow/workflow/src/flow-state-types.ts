import type { FlowDefinition,FlowRecipeNode,FlowValue } from './flow-types.ts'
/** Stable identity scopes supplied by Host, not proof of access. */
export interface FlowRunScope { readonly sessionId:string;readonly scopeId:string }
/** Inputs/outputs previously validated against a scalar schema. */
export type FlowValues=Readonly<Record<string,FlowValue>>
/** Exact declared recipe identity; digest is unverified until Host checks it. */
export type FlowRecipeIdentity=FlowRecipeNode['recipe']
/** Receipt binding linking a recipe attempt to a run generation and exact inputs. */
export interface FlowBinding {
  readonly node:string
  readonly generation:number
  readonly attempt:number
  readonly recipe:FlowRecipeIdentity
  readonly inputs:FlowValues
}
/** Closed state transitions. Running does not prove actual execution. */
export type FlowRunStatus='ready'|'running'|'paused'|'failed'|'uncertain'|'completed'|'cancelled'
/** Immutable checkpoint for an input or a hypothetical recipe. */
export type FlowCheckpoint=
  |{ readonly status:'pending';readonly generation:number;readonly attempt:number }
  |{ readonly status:'running';readonly generation:number;readonly attempt:number;readonly binding:FlowBinding }
  |{ readonly status:'completed';readonly generation:number;readonly attempt:number;readonly outputs:FlowValues }
  |{ readonly status:'failed'|'uncertain';readonly generation:number;readonly attempt:number;readonly binding:FlowBinding;readonly code:string }
interface EventBase {
  readonly schemaVersion:1
  readonly runId:string
  readonly scope:FlowRunScope
  readonly requestId:string
  readonly expectedRevision:number
}
/** Creation snapshots the normalized definition, unverified digest and validated inputs. */
export interface FlowCreateEvent extends EventBase {
  readonly kind:'create'
  readonly definition:FlowDefinition
  readonly digest:string
  readonly inputs:FlowValues
}
/** One typed, inert mutation event; persistence and execution remain outside this package. */
export type FlowRunEvent=FlowCreateEvent
  |(EventBase&{ readonly kind:'patch';readonly inputs:FlowValues })
  |(EventBase&{ readonly kind:'launch'|'pause'|'resume'|'cancel'|'interrupt' })
  |(EventBase&{ readonly kind:'node-start';readonly binding:FlowBinding })
  |(EventBase&{ readonly kind:'node-result';readonly binding:FlowBinding;readonly outputs:FlowValues })
  |(EventBase&{ readonly kind:'node-failure';readonly binding:FlowBinding;readonly outcome:'failed'|'uncertain';readonly code:string })
/** Immutable reducer snapshot backed only by a bounded in-memory event journal. */
export interface FlowRunState {
  readonly schemaVersion:1
  readonly runId:string
  readonly scope:FlowRunScope
  readonly definition:FlowDefinition
  readonly digest:string
  readonly revision:number
  readonly generation:number
  readonly status:FlowRunStatus
  readonly inputs:FlowValues
  readonly nodes:Readonly<Record<string,FlowCheckpoint>>
  readonly order:readonly string[]
  readonly journal:readonly FlowRunEvent[]
  readonly executionAuthorized:false
  readonly effectsExecuted:0
  readonly persistenceVerified:false
}
