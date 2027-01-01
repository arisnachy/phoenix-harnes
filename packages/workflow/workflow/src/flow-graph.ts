/** Pure, bounded DAG topology vocabulary matching the legacy amplifier order. */
export interface WorkflowGraphNode { readonly id: string; readonly dependsOn: readonly string[] }
/**
 * Compile the topology of already-normalized dependency nodes, rejecting cycles.
 * @param nodes - bounded nodes and their dependency identities.
 * @param errorPrefix - prefix used by the caller to identify contract errors.
 * @returns deterministic dependency-first order; no execution is authorized.
 */
export function compileWorkflowGraph(nodes: readonly WorkflowGraphNode[], errorPrefix='FLOW'): string[] {
  const fail=(code:string):never=>{throw Error(`${errorPrefix}_${code}`)}
  if(nodes.length>64||nodes.some(n=>n.dependsOn.length>64))fail('LIMIT')
  const byId=new Map(nodes.map(n=>[n.id,n]))
  if(byId.size!==nodes.length)fail('DUPLICATE')
  const order:string[]=[],done=new Set<string>(),visiting=new Set<string>()
  const visit=(key:string):void=>{
    if(done.has(key))return
    if(visiting.has(key))fail('CYCLE')
    const n=byId.get(key)
    if(!n)throw Error(`${errorPrefix}_UNKNOWN_DEPENDENCY`)
    visiting.add(key); n.dependsOn.forEach(visit); visiting.delete(key); done.add(key); order.push(key)
  }
  for(const n of nodes)visit(n.id)
  return order
}
