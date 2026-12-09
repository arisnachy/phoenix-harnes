import {parseTrace, diagnose} from './informe.mjs';

import assert from 'node:assert/strict';
const h='b87ad123-ac54-4fd5-ac16-bbff5dd0e1bb';
const n='47c9e1b9-137f-4c6d-8898-281b25321d01';
const base=[
 {phase:'assembled',id:h,systemChars:13944,toolCount:1,unexpected:'NOT-OUTPUT'},
 {phase:'linked',id:h,native:n},
 {phase:'dispatch',id:n,nativeBytes:16821,schemas:1,num_ctx:16384},
];
const end={phase:'terminal',id:n,pass:1,input:4670,cached:0,prefillMs:194710,firstBridgeTextMs:195000};
const feed=(...r)=>parseTrace([...base,...r].map(x=>JSON.stringify(x)).join('\n')+'\n');
let checks=0;
const check=(name, f)=>{f();checks++;console.log('ok '+name)};
check('cold prefill attributed',()=>assert.equal(diagnose(feed(end)).diagnosis,'procesamiento_de_entrada_sin_cache'));
check('unknown cache never reported as zero',()=>assert.equal(diagnose(feed({...end,cached:undefined})).diagnosis,'procesamiento_de_entrada'));
check('invalid native cache treated as unknown',()=>assert.equal(diagnose(feed({...end,cached:7000})).passes[0].cached,null));
check('missing terminal is not cancellation',()=>{const a=diagnose(feed());assert.equal(a.diagnosis,'no_concluyente');assert.equal(a.ui,null)});
check('tool or other pass not blamed on desktop',()=>{const a=diagnose(feed({...end,prefillMs:200,firstBridgeTextMs:350}),{auditId:h,synthetic:true,visibility:'foreground',sendAcceptedAtMs:100,firstTextAtMs:9000});assert.equal(a.diagnosis,'no_concluyente');assert.equal(a.ui.firstVisibleMs,8900)});
check('wrong UI is rejected',()=>{assert.equal(diagnose(feed(end),{auditId:n,synthetic:true,visibility:'foreground',sendAcceptedAtMs:100,firstTextAtMs:9000}).ui,null)});
check('unlinked rows do not correlate',()=>{assert.equal(diagnose({records:feed(end).records.filter(r=>r.phase!=='linked')}).diagnosis,'no_concluyente')});
check('ambiguous links rejected',()=>assert.equal(diagnose(feed(base[1],end)).diagnosis,'no_concluyente'));
check('multiple conflicting terminals rejected',()=>assert.equal(diagnose(feed(end,end)).diagnosis,'no_concluyente'));
check('ignores a single truncated tail',()=>{const a=parseTrace(feed(end).records.map(x=>JSON.stringify(x)).join('\n')+'\n{"i');assert.equal(a.incompleteTail,true);assert.equal(diagnose(a).diagnosis,'procesamiento_de_entrada_sin_cache')});
check('malformed complete row is not silent',()=>assert.equal(diagnose(parseTrace('broken\n')).diagnosis,'no_concluyente'));
check('blocks oversized sources',()=>assert.throws(()=>parseTrace('a'.repeat(8193))));
check('report never contains raw/unexpected fields or IDs',()=>{const s=JSON.stringify(diagnose(feed(end)));assert(!s.includes(h)&&!s.includes(n)&&!s.includes('NOT-OUTPUT'));});
check('only known source labels are retained',()=>{const a=diagnose(feed(end,{phase:'attribution',id:h,projectedTextChars:14413,serializedSectionsChars:14524,rows:[['reality',1,14400],['PRIVATE-NAME',1,9300]]}));assert.equal(a.sources.projectedTextChars,14413);assert.equal(a.sources.attributionMetadataChars,14524);assert.deepEqual(a.sources.families,[{category:'reality',sections:1,chars:14400}]);assert(!JSON.stringify(a).includes('PRIVATE-NAME'));});
check('unrelated attribution is never attached',()=>assert.equal(diagnose(feed(end,{phase:'attribution',id:n,rows:[['policy',1,10]]})).sources,null));
console.log(checks+' checks passed');
