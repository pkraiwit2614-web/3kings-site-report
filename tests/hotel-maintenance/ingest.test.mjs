import test from 'node:test';
import assert from 'node:assert/strict';
import {captureVerifiedMaintenanceEvents,validateMaintenanceProposal,proposeMaintenanceClassification} from '../../operations/cloudflare/hotel-maintenance-ingest.mjs';
const g='C'+'a'.repeat(32), other='C'+'b'.repeat(32);
const message=(id,group=g)=>({type:'message',timestamp:Date.UTC(2026,0,1),source:{type:'group',groupId:group,userId:'private'},replyToken:'private',message:{type:'text',id,text:'A000 synthetic'}});
test('only enabled exact group, no sender or reply token stored, redelivery dedup',async()=>{
 const seen=new Set(), calls=[];
 const capture=async p=>{calls.push(p);if(seen.has(p.p_message_id))return 'duplicate';seen.add(p.p_message_id);return 'captured'};
 const r=await captureVerifiedMaintenanceEvents({enabled:true,groupId:g,events:[message('1'),message('1'),message('2',other),{...message('3'),source:{type:'user'}}],capture});
 assert.equal(r.captured,1);assert.equal(r.duplicate,1);assert.equal(calls.length,2);assert(!JSON.stringify(calls).includes('private'));
 assert.equal((await captureVerifiedMaintenanceEvents({enabled:false,groupId:g,events:[message('4')],capture})).captured,0);
});
test('unsend and transient failure surfaced; no outgoing actions',async()=>{
 let call;
 const r=await captureVerifiedMaintenanceEvents({enabled:true,groupId:g,events:[{type:'unsend',timestamp:Date.UTC(2026,0,1),source:{type:'group',groupId:g},unsend:{messageId:'99'}},message('2')],capture:async p=>{if(p.p_withdrawn){call=p;return 'withdrawn'}throw Error('offline')}});
 assert.equal(r.withdrawn,1);assert.equal(r.errors,1);assert.equal(call.p_text,null);
});
test('invalid events cannot write',async()=>{
 const r=await captureVerifiedMaintenanceEvents({enabled:true,groupId:g,events:[message('bad'),{...message('9'),timestamp:0}],capture:async()=>{throw Error('unexpected')}});
 assert.equal(r.invalid,2);assert.equal(r.errors,0);
});
test('model cannot close tickets or invent room, all proposals require review',async()=>{
 const r=validateMaintenanceProposal({action:'close',category:'electrical',location:'B999',status:'closed',summary:'suggestion',owner:'hotel'},'A000 synthetic');
 assert.deepEqual(r,{action:'review',category:'electrical',location:null,status:'unknown',summary:'suggestion',requires_review:true});
 const valid=await proposeMaintenanceClassification({text:'A000 synthetic',runModel:async()=>JSON.stringify({action:'new_candidate',category:'electrical',location:'A000',status:'reported',summary:'synthetic'})});
 assert.equal(valid.location,'A000');assert.equal(valid.requires_review,true);
});
