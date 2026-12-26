import {readFileSync,readdirSync,realpathSync,lstatSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {createHash} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const integer=n=>Number.isSafeInteger(n);
function ownedFile(root,name,limit){
  if(typeof name!=='string'||basename(name)!==name||name.includes(':'))throw Error('Unsafe filename');
  const path=join(root,name), stat=lstatSync(path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit||dirname(realpathSync(path))!==root)throw Error('Unsafe preview artifact');
  return {path,buffer:readFileSync(path)};
}
// This function belongs in the owned worker polling loop. The host must revalidate
// the candidate hash and register a user-visible session attachment before publishing.
export function createPreviewReader({outputDir,chunks,total=chunks.length,onReject=()=>{}}){
  const owned=realpathSync(outputDir);
  const seen=new Set();
  if(!integer(total)||total<1||total>240||chunks.length!==total)throw Error('Invalid preview plan');
  return ()=>{
    const dir=join(owned,'phoenix-take-previews');
    let root,files;
    try{
      root=realpathSync(dir);
      if(dirname(root)!==owned||lstatSync(dir).isSymbolicLink())throw Error('Escaped preview directory');
      files=readdirSync(root).filter(n=>/^take-\d{4}-[a-f0-9]{32}\.json$/.test(n)).sort();
    }catch(e){if(e.code!=='ENOENT')onReject(e.message);return [];}
    const results=[];
    for(const name of files){
      if(seen.has(name))continue;
      try{
        const {buffer}=ownedFile(root,name,8192);
        const m=JSON.parse(buffer), i=m.ordinal, chunk=chunks[i-1];
        if(m.type!=='ng-take-preview'||m.state!=='candidate'||m.seamFinalized!==false||m.decoder!=='full-vae-local'||!integer(i)||i<1||i>total||m.total!==total||m.fps!==24||!chunk)throw Error('Invalid manifest');
        const start=chunk.storyStartFrame??Math.round(chunk.start*24),end=chunk.storyEndFrame??Math.round(chunk.end*24),head=chunk.head;
        if(m.storyStartFrame!==start||m.storyEndFrame!==end||m.frames!==end-start||m.headFrames!==head||name.slice(5,9)!==String(i).padStart(4,'0'))throw Error('Manifest differs from approved plan');
        const stem=name.slice(0,-5);
        if(m.previewPath!==stem+'.mp4'||m.thumbnailPath!==stem+'.jpg')throw Error('Non-manifest artifact');
        const video=ownedFile(root,m.previewPath,24_000_000), thumb=ownedFile(root,m.thumbnailPath,500_000);
        if(video.buffer.length!==m.bytes||sha(video.buffer)!==m.sha256||sha(thumb.buffer)!==m.thumbnailSha256||video.buffer.toString('ascii',4,8)!=='ftyp'||thumb.buffer.toString('hex',0,3)!=='ffd8ff')throw Error('Media integrity mismatch');
        results.push({...m,previewPath:video.path,thumbnailPath:thumb.path});
      }catch(e){onReject(e.message);}
      seen.add(name);
    }
    return results;
  };
}
