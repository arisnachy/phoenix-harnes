/** Recover an omitted or exactly empty hybrid summary from the authored scene; never replace malformed nonempty input. */
export function deriveLocalH3VideoPrompt(script:Record<string,unknown>,scenes:readonly string[],hybrid:boolean):Record<string,unknown>{
  if(hybrid&&(!Object.hasOwn(script,'videoPrompt')||script.videoPrompt==='')&&scenes.length>=1
    &&scenes.every(scene=>typeof scene==='string'&&scene.trim().length>=3&&scene.length<=2500&&!scene.includes('\0')))
    return { ...script,videoPrompt:scenes[0] }
  return script
}
