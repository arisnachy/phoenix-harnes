// PHOENIX-owned provisioning and runtime validation. No network, installation, or GPL source is bundled.
import {createHash} from 'node:crypto';
import {createReadStream,readFileSync,readdirSync,realpathSync,lstatSync,statSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join,dirname,relative,isAbsolute,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
export const UPSTREAM_COMMIT='6664d75f459d06a9672ac8fbf28ffec59fbaf71a';
export const MODEL_ASSETS=Object.freeze([
 ['diffusion_models','Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_TurboFusion8s_pruned_int8_convrot.safetensors',21054892728,'2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e'],
 ['text_encoders','qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',15687142551,'35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6'],
 ['vae','minimax_h3_video_vae_int8_convrot.safetensors',2811065184,'52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e'],
 ['vae','minimax_h3_audio_vae_fp32.safetensors',605254808,'8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48']]);
const bundle=dirname(fileURLToPath(import.meta.url)),sha=x=>createHash('sha256').update(x).digest('hex'),validHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const eq=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function canonical(p,type){if(typeof p!=='string'||!isAbsolute(p)||p.includes('\0')||p.startsWith('\\\\')||p.startsWith('//'))throw Error('A canonical local absolute path is required');const r=realpathSync(p);if(!eq(resolve(p),r)||lstatSync(p).isSymbolicLink())throw Error('Path must not traverse links: '+basename(p));if(type==='dir'?!statSync(r).isDirectory():!statSync(r).isFile())throw Error('Wrong path type');return r}
function inside(base,p){const r=relative(base,p);return r!==''&&!r.startsWith('..')&&!isAbsolute(r)}
async function hashFile(path){const h=createHash('sha256');for await(const x of createReadStream(path))h.update(x);return h.digest('hex')}
async function treeHash(root,skipRoot=[]){const hash=createHash('sha256');let count=0;
 async function walk(path,prefix=''){for(const x of readdirSync(path,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))){
  if(x.name==='__pycache__'||x.name==='.git'||x.name.endsWith('.pyc')||(!prefix&&skipRoot.includes(x.name)))continue;
  const here=join(path,x.name),rel=prefix+x.name;if(x.isSymbolicLink())throw Error('Unexpected link in verified runtime tree: '+rel);
  if(x.isDirectory())await walk(here,rel+'/');else{const s=lstatSync(here);if(!s.isFile())throw Error('Unsafe runtime object');const digest=await hashFile(here);hash.update(JSON.stringify([rel,s.size,digest])+'\n');if(++count>300000)throw Error('Runtime tree file cap');}
 }}await walk(root);return {sha256:hash.digest('hex'),count};}
function configPaths(c){if(c?.schemaVersion!==1)throw Error('Invalid provisioning schema');const out={schemaVersion:1};for(const k of ['runtimeRoot','comfyRoot','depsRoot','modelsRoot','jobsRoot','upstreamRoot','pythonRoot'])out[k]=canonical(c[k],'dir');out.pythonPath=canonical(c.pythonPath,'file'); // Embedded Python may add paths through its adjacent _pth. Reject ambient/unverified startup package roots.
 for(const name of readdirSync(dirname(out.pythonPath)).filter(n=>n.endsWith('._pth'))){for(const line of readFileSync(join(dirname(out.pythonPath),name),'utf8').split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#')&&x!=='import site')){if(line.startsWith('import '))throw Error('Unexpected startup import');const target=resolve(dirname(out.pythonPath),line);if(!eq(target,out.pythonRoot)&&!inside(out.pythonRoot,target)&&!eq(target,out.comfyRoot)&&!inside(out.comfyRoot,target))throw Error('Python startup path escapes verified runtime');}}
 if(!inside(out.pythonRoot,out.pythonPath)||!inside(out.runtimeRoot,out.comfyRoot)||!inside(out.runtimeRoot,out.depsRoot)||!inside(out.runtimeRoot,out.jobsRoot)||inside(out.comfyRoot,out.jobsRoot)||inside(out.upstreamRoot,out.jobsRoot)||inside(out.modelsRoot,out.jobsRoot))throw Error('Runtime/jobs ownership mismatch');
 if(eq(out.comfyRoot,out.upstreamRoot)||eq(out.modelsRoot,out.comfyRoot))throw Error('Runtime scopes overlap');
 const custom=join(out.comfyRoot,'custom_nodes');const expected=['ComfyUI-MiniMaxH3-Director','PHOENIX-NG-Take-Preview'];if(JSON.stringify(readdirSync(custom).filter(x=>!x.startsWith('.')&&x!=='__pycache__').sort())!==JSON.stringify(expected))throw Error('Only reviewed custom nodes allowed');
 if(!eq(realpathSync(join(custom,expected[0])),out.upstreamRoot))throw Error('Wrong external Director target');
 out.previewRoot=realpathSync(join(custom,expected[1]));if(!inside(out.comfyRoot,out.previewRoot))throw Error('Preview plugin must be owned local code');
 const head=execFileSync('git',['-C',out.upstreamRoot,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();if(head!==UPSTREAM_COMMIT)throw Error('External Director commit mismatch');
 const dirty=execFileSync('git',['-C',out.upstreamRoot,'status','--porcelain','--untracked-files=all'],{encoding:'utf8',windowsHide:true}).trim();if(dirty)throw Error('External Director source is not pristine');
 out.upstreamCommit=head;
 return out;
}
const bundleFiles=['ng-worker-preview.mjs','launch-cpu.py','probe-media.py','trim-tail.py','ng-progress.mjs','ng-seam-gate.py','preview-reader.mjs','provision-contract.mjs','preview-node/__init__.py','preview-node/preview_core.py'];
async function owned(){const files={};for(const name of bundleFiles){const path=canonical(join(bundle,name),'file');if(!inside(bundle,path))throw Error('Bundle escaped');files[name]=await hashFile(path);}return files}
async function compute(c){const p=configPaths(c);const ownedHashes=await owned();const ownPreview=await treeHash(join(bundle,'preview-node')),installedPreview=await treeHash(p.previewRoot);if(ownPreview.sha256!==installedPreview.sha256)throw Error('Installed preview differs from owned package');const modelAssets=[];
 for(const [kind,name,size,expected] of MODEL_ASSETS){const f=canonical(join(p.modelsRoot,kind,name),'file');if(!inside(p.modelsRoot,f)||statSync(f).size!==size)throw Error('Model size/path mismatch: '+name);if(await hashFile(f)!==expected)throw Error('Model content hash mismatch: '+name);modelAssets.push({kind,name,size,sha256:expected});}
 const [comfy,upstream,deps,python]=await Promise.all([treeHash(p.comfyRoot,['models','custom_nodes','input','output','user','temp','.git']),treeHash(p.upstreamRoot),treeHash(p.depsRoot),treeHash(p.pythonRoot)]);
 return {...p,ownedHashes,modelAssets,pythonExeSha256:await hashFile(p.pythonPath),treeHashes:{comfy,upstream,deps,python,preview:installedPreview}};
}
export async function verifyHostConfig(path,expectedSha){if(!validHash(expectedSha))throw Error('Trusted host config digest required');path=canonical(path,'file');const bytes=readFileSync(path);if(bytes.length>65536||sha(bytes)!==expectedSha)throw Error('Trusted host config digest mismatch');const c=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));const actual=await compute(c);if(JSON.stringify(actual)!==JSON.stringify(c))throw Error('Provisioned runtime differs; reverify on trusted host');return actual;}
// Run only locally by installer/operator with a draft mapping of known existing roots; config digest is pinned by host separately, not supplied by user request.
export async function attestLocal(draftPath,outPath){const draft=JSON.parse(readFileSync(canonical(draftPath,'file'),'utf8').replace(/^\uFEFF/,''));if(existsSync(outPath))throw Error('New config path required');const c=await compute(draft),body=JSON.stringify(c,null,2);writeFileSync(outPath,body,{flag:'wx'});return {path:resolve(outPath),sha256:sha(body),upstreamCommit:c.upstreamCommit,models:c.modelAssets.map(m=>({name:m.name,sha256:m.sha256}))}}
if(process.argv[1]&&eq(resolve(process.argv[1]),fileURLToPath(import.meta.url))){try{if(process.argv[2]==='--attest'&&process.argv.length===5)console.log(JSON.stringify(await attestLocal(process.argv[3],process.argv[4])));else if(process.argv[2]==='--verify'&&process.argv.length===5){const result=await verifyHostConfig(process.argv[3],process.argv[4]);console.log(JSON.stringify({verified:true,upstreamCommit:result.upstreamCommit,models:result.modelAssets.length}));}else throw Error('use --attest draft.json new-config.json or --verify config.json sha256')}catch(e){console.error(JSON.stringify({verified:false,error:e.message}));process.exitCode=1}}
