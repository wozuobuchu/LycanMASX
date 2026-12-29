import { startBatch } from '../../src/ai/batch.ts';
import assert from 'node:assert/strict';
import { mockMove } from '../hosted-room.mjs';
import { decide } from '../../src/ai/model.ts';
import { actionsFor } from '../../src/ai/action-adapter.ts';
import { observation } from '../../src/ai/turn.ts';

export function player(actions=[]){
    return {room:{running:true,game_id:'7',window_id:'8',current_game:{window_id:'8',phase:'collaboration',day:1,night:2,
        participants:[{seat:3,display_name:'三号',alive:true}],configuration:{deck:{},rules:{victory:'eliminate_group',public_ballots:false}},candidates:[]},
        last_result:{cards:[{seat:3,role:'hidden-next'}]}},self:{user_id:'22',private_stream_id:'10',actions,chat:{collaboration:'write'},
        current_game:{seat:2,role:'seer',dealt_role:'seer',faction:1,known_wolves:[],skills:[],submitted:[],knowledge:[]}}};
}
export const inspect=(p,rows=[],query='',previous={})=>JSON.parse(observation({pair:p,actions:actionsFor(p),rows,gap:false,remaining:20000,recall:query,feedback:'',previous}));
export const decision=id=>({action:'decision',decision_id:id,choices:['accept','reject'],candidates:[3],min_targets:1,max_targets:1});
export const chat=id=>({action:'game_chat',channel:'collaboration',decision_id:id});
export const ballotCall={id:'ballot',index:0,tool:'vote',args:{target:3}};

export function mockDecisionRequest(t, onRequest) {
    let delivered;
    t.mock.method(globalThis,'fetch',async (_url,init)=>{
        const body=JSON.parse(init.body);
        onRequest?.(body);
        const {content}=body.messages.find(m=>m.role==='user');
        delivered=JSON.parse(Array.isArray(content) ? content[0].text : content);
        const move=mockMove(delivered);
        return Response.json({id:'mock',model:body.model,created:1,choices:[{index:0,finish_reason:'tool_calls',
            message:{role:'assistant',content:null,tool_calls:[{id:'one',type:'function',function:{name:move.tool,arguments:JSON.stringify(move.args)}}]}}]});
    });
    return async (p,rows=[],gap=false,query='',{provider='deepseek',language,localActions=[],notes=[],feedback,page,recentEvents}={})=>{
        const options=[...actionsFor(p),...localActions];
        const result=await decide({language,provider,model:'mock',apiKey:'offline-test',reasoningEffort:'off',kind:'decision',timeoutMs:5000,
            observation:observation({language,pair:p,actions:options,rows,gap,remaining:20000,recall:query,feedback,notes,page,recentEvents})});
        assert.equal(result.ok,true,result.detail);
        return delivered;
    };
}

export function noteBatch(window,batchId,...edits){
    const calls=edits.map(([tool,args,error],index)=>({tool,args,...error && {invalid:true,error},id:String(index),index,batchId}));
    return startBatch(window,calls,calls.map(call=>({action:call.tool})));
}
