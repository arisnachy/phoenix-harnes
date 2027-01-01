/** Browser-safe declarative V1 flow. No authority, arbitrary code or external calls. */
export type FlowPortType = 'number' | 'string' | 'boolean'
/** A scalar accepted at a typed declarative data port. */
export type FlowValue = number | string | boolean
/** Named scalar port types, validated as strict own data. */
export type FlowSchema = Readonly<Record<string,FlowPortType>>
/** Reference to one output port produced by a node. */
export interface FlowRef { readonly node:string; readonly port:string }
/** Optional activation dependent on a referenced boolean port. */
export interface FlowGate { readonly ref:FlowRef; readonly equals:boolean }
interface FlowNodeBase { readonly id:string; readonly when?:FlowGate }
/** Source node selecting a declared flow input. */
export interface FlowInputNode extends FlowNodeBase { readonly kind:'input';readonly key:string;readonly when?:never }
/** Same-typed scalar comparison with a boolean output. */
export interface FlowConditionNode extends FlowNodeBase { readonly kind:'condition';readonly left:FlowRef;readonly right:FlowRef;readonly operator:'eq'|'lt'|'le'|'gt'|'ge' }
/** Identity and declared ports of a hypothetical recipe, not an execution receipt. */
export interface FlowRecipeNode extends FlowNodeBase { readonly kind:'recipe';readonly recipe:{ readonly id:string;readonly version:number;readonly digest:string };readonly inputs:Readonly<Record<string,FlowRef>>;readonly inputSchema:FlowSchema;readonly outputSchema:FlowSchema }
/** An exclusive merge of sources with the same type. Multiple active sources are ambiguous. */
export interface FlowJoinNode extends FlowNodeBase { readonly kind:'join';readonly sources:readonly FlowRef[] }
/** Supported V1 declarative node union. */
export type FlowNode = FlowInputNode|FlowConditionNode|FlowRecipeNode|FlowJoinNode
/** Versioned flow contract for manually invoked simulation. */
export interface FlowDefinition { readonly schemaVersion:1;readonly id:string;readonly version:number;readonly inputSchema:FlowSchema;readonly nodes:readonly FlowNode[];readonly outputRefs:Readonly<Record<string,FlowRef>>;readonly budget:{ readonly maxNodes:number };readonly trigger:{ readonly kind:'manual' } }
/** Validated immutable topology; never an authorization grant. */
export interface FlowPlan { readonly definition:FlowDefinition;readonly order:readonly string[];readonly executionAuthorized:false }
/** Result of simulation: known, unknown, or unreachable. */
export type FlowSimValue={ readonly kind:'known';readonly value:FlowValue }|{ readonly kind:'unknown' }|{ readonly kind:'unreachable' }
/** Immutable simulated state with zero external effects. */
export interface FlowSimulation { readonly nodes:readonly { readonly id:string;readonly status:'known'|'hypothetical'|'skipped'|'ambiguous' }[];readonly outputs:Readonly<Record<string,FlowSimValue>>;readonly simulationOnly:true;readonly executionAuthorized:false;readonly effectsExecuted:0 }
