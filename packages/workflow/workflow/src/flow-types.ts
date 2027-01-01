/** Browser-safe declarative V1 flow. No authority, arbitrary code or external calls. */
export type FlowPortType = 'number' | 'string' | 'boolean'
export type FlowValue = number | string | boolean
export type FlowSchema = Readonly<Record<string,FlowPortType>>
export interface FlowRef { readonly node:string; readonly port:string }
export interface FlowGate { readonly ref:FlowRef; readonly equals:boolean }
interface FlowNodeBase { readonly id:string; readonly when?:FlowGate }
export interface FlowInputNode extends FlowNodeBase { readonly kind:'input';readonly key:string;readonly when?:never }
export interface FlowConditionNode extends FlowNodeBase { readonly kind:'condition';readonly left:FlowRef;readonly right:FlowRef;readonly operator:'eq'|'lt'|'le'|'gt'|'ge' }
export interface FlowRecipeNode extends FlowNodeBase { readonly kind:'recipe';readonly recipe:{ readonly id:string;readonly version:number;readonly digest:string };readonly inputs:Readonly<Record<string,FlowRef>>;readonly inputSchema:FlowSchema;readonly outputSchema:FlowSchema }
/** An exclusive merge of sources with the same type. Multiple active sources are ambiguous. */
export interface FlowJoinNode extends FlowNodeBase { readonly kind:'join';readonly sources:readonly FlowRef[] }
export type FlowNode = FlowInputNode|FlowConditionNode|FlowRecipeNode|FlowJoinNode
export interface FlowDefinition { readonly schemaVersion:1;readonly id:string;readonly version:number;readonly inputSchema:FlowSchema;readonly nodes:readonly FlowNode[];readonly outputRefs:Readonly<Record<string,FlowRef>>;readonly budget:{ readonly maxNodes:number };readonly trigger:{ readonly kind:'manual' } }
export interface FlowPlan { readonly definition:FlowDefinition;readonly order:readonly string[];readonly executionAuthorized:false }
export type FlowSimValue={ readonly kind:'known';readonly value:FlowValue }|{ readonly kind:'unknown' }|{ readonly kind:'unreachable' }
export interface FlowSimulation { readonly nodes:readonly { readonly id:string;readonly status:'known'|'hypothetical'|'skipped'|'ambiguous' }[];readonly outputs:Readonly<Record<string,FlowSimValue>>;readonly simulationOnly:true;readonly executionAuthorized:false;readonly effectsExecuted:0 }
