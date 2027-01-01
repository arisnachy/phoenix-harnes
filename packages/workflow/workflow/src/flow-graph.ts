/** Pure, bounded DAG topology shared with the existing amplifier contract. */
export interface WorkflowGraphNode { readonly id: string; readonly dependsOn: readonly string[] }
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
  nodes.forEach(n=>visit(n.id))
  return order
}
