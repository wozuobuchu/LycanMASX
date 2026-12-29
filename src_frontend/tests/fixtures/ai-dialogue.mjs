import assert from 'node:assert/strict';
import {forwardSocket} from '../room-browser.mjs';

export const delay=ms=>new Promise(r=>setTimeout(r,ms));
export const move=(option,args={})=>({tool:option.tool,args});
function resolveEvent(v,event){
    if(!event.ref)return event;
    const pages=[v.feedback,v.feedback?.modelBeforeAutomatic,v.feedback?.previousBatch,v.feedback?.previousBatch?.modelBeforeAutomatic]
        .flatMap(batch=>batch?.steps ?? []).flatMap(step=>step.value?.entries ?? []);
    const row=[...v.recalled ?? [],...pages,...v.recallEvidence?.entries ?? [],...v.recentEvents ?? []]
        .find(r=>!r.event.ref && r.source+'#'+r.event.seq===event.ref);
    assert.ok(row,'Missing history reference '+event.ref);
    const {ref,...metadata}=event;
    return {...row.event,...metadata};
}
export const raw=v=>v.history.flatMap(h=>h.recent).map(event=>resolveEvent(v,event));
export function lastRecall(v){
    const page=v.feedback?.steps?.findLast(s=>s.tool==='recall' && s.state==='success')?.value;
    return page && {...page,entries:page.entries.map(row=>({...row,event:resolveEvent(v,row.event)}))};
}

// The receipt can precede the speech's public echo, even after a handoff.
export function latestSpeech(v,events=raw(v)){
    const steps=v.feedback?.window===v.clock.window ? v.feedback?.steps : undefined;
    return steps?.findLast(s=>s.tool==='speak' && s.state==='success')?.args.text ??
        events.findLast(e=>e.channel==='game' && e.seat===v.private.seat && e.window_id===v.clock.window)?.text;
}

export function skipNight(v){
    if(v.clock.phase!=='night_actions')return;
    const skip=v.options.find(a=>a.action==='pass');
    if(skip)return move(skip);
}

// Reach the tenth request with valid auxiliary batches between pairs of validation errors.
export function campaignBudgetMove(attempt){
    if(attempt===3)return {tool:'append_note',args:{text:'核对本窗竞选记录'}};
    if(attempt%3===0)return {tool:'recall',args:{query:'窗口'+attempt}};
    return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
}

// Let IndexedDB commit the note but hold the notification seen by the seat.
export async function holdNoteReceipt(page){
    await page.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args){
            const request=put.apply(this,args);
            if(this.name==='notebooks'){
                IDBObjectStore.prototype.put=put;
                request.addEventListener('success',event=>event.stopImmediatePropagation(),{once:true});
                this.transaction.addEventListener('complete',()=>{
                    window.releaseHeldNote=()=>request.dispatchEvent(new Event('success'));
                });
            }
            return request;
        };
    });
}

export async function waitForDecision(page,match){
    for(let i=0;i<150;i++){
        const entry=await page.evaluate(async({window,seat,kind,tool,state,batchId,outcome})=>{
            const db=await new Promise((ok,fail)=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
            try{
                const store=db.transaction('decisions').objectStore('decisions');
                const read=request=>new Promise((ok,fail)=>{request.onsuccess=()=>ok(request.result);request.onerror=()=>fail(request.error);});
                const [rows,keys]=await Promise.all([read(store.getAll()),read(store.getAllKeys())]);
                const index=rows.findIndex(e=>e.window===window && e.seat===seat && e.kind===kind && (!batchId || e.batchId===batchId) &&
                    (!tool || e.steps?.some(s=>s.tool===tool && s.state===state)) && (!outcome || e.outcome===outcome));
                if(index<0)return;
                const entry=rows[index], batch=entry.steps?.[0]?.batchId;
                return {...entry,decisionKey:keys[index],copies:rows.filter(e=>e.steps?.[0]?.batchId===batch).length};
            }finally{db.close();}
        },match);
        if(entry)return entry;
        await delay(40);
    }
    assert.fail('Missing recorded decision '+JSON.stringify(match));
}

// Routed sockets forward through Node. Match each server receipt to the write on that socket.
export async function forwardWithReceipts(host,url,onReceive,onSend){
    const accepted=[], seats=new Map(), pending=new Map();
    await forwardSocket(host,url,url,(m,route)=>{
        if(m.data?.game_id)pending.set(route,{id:m.request_id,action:{...m.data,seat:seats.get(route)}});
        return onSend?.(m,route);
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        const sent=pending.get(route);
        if(sent && sent.id===m.request_id){
            if(m.ok)accepted.push(sent.action);
            pending.delete(route);
        }
        return onReceive(m,route,seats.get(route));
    });
    return accepted;
}

export async function seatCheckpoint(page,user,windowId){
    const handle=await page.waitForFunction(({user,windowId})=>{
        const prefix='lycan:host:requests:';
        for(const [key,value] of Object.entries(sessionStorage)){
            if(!key.startsWith(prefix) || JSON.parse(key.slice(prefix.length))[2]!==user)continue;
            const saved=JSON.parse(value);
            if(saved.window===windowId)return saved;
        }
    },{user,windowId});
    return handle.jsonValue();
}
