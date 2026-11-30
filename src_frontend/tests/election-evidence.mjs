import assert from 'node:assert/strict';

export function campaignStage(phase,voteKind) {
    if(phase==='sheriff_signup')return 'signup';
    if(phase==='sheriff_speech' || (phase==='tie_speech' && voteKind==='sheriff'))return 'speech';
    if(phase==='sheriff_vote' || (phase==='tie_vote' && voteKind==='sheriff'))return 'vote';
}

export function verifyCampaign(election,eligibleVoters) {
    const campaigns=new Map(), actual=new Set();
    for(const a of election){
        const stage=campaignStage(a.phase,a.voteKind);
        if(!stage)continue;
        // A self-destruct can interrupt the election. Registration starts afresh the next morning.
        const campaign=campaigns.get(a.night) ?? {candidates:new Set(),speakers:new Set(),voters:new Set()};
        campaigns.set(a.night,campaign);
        if(stage==='signup' && a.action==='sheriff_candidacy' && a.standing===true)campaign.candidates.add(a.seat);
        if(stage==='speech' && campaign.candidates.has(a.seat)){
            if(a.action==='game_chat' && a.channel==='game' && a.text?.trim())campaign.speakers.add(a.seat);
            if(a.action==='sheriff_candidacy' && a.standing===false && campaign.speakers.has(a.seat))campaign.withdrawn ??= a.seat;
        }
        if(stage==='vote' && a.action==='vote'){
            const key=JSON.stringify([a.window_id,a.seat]);
            assert.ok(!actual.has(key),'Each voter must cast once per election window');
            actual.add(key);
            campaign.voters.add(a.seat);
            if(campaign.withdrawn!==undefined)campaign.ballotAfterWithdrawal=true;
        }
    }
    assert.ok(eligibleVoters?.length>0 && actual.size>0,'The fixture must observe private election vote permissions and receipts');
    const expected=new Set(eligibleVoters.flatMap(({window,seats})=>seats.map(seat=>JSON.stringify([window,seat]))));
    assert.deepEqual(actual,expected,'Every seat offered an election vote must have a server-accepted ballot');
    for(const {voters,candidates} of campaigns.values())
        assert.ok([...voters].every(seat=>!candidates.has(seat)),'A registered candidate has no vote in that election');
    const complete=[...campaigns.values()].find(c=>c.candidates.size>=3 && c.ballotAfterWithdrawal);
    assert.ok(complete,'One campaign must include three entrants, a formal withdrawal after speaking, and a confirmed ballot');
    return {candidates:[...complete.candidates],withdrawn:complete.withdrawn};
}

/** Check observable choices against the original accepted actions of this particular deal. */
export function verifyElection({election,eligibleVoters,wolfDiscussion,wolfExchanges}) {
    const campaign=verifyCampaign(election,eligibleVoters);
    for(const reply of wolfExchanges){
        const window=reply.window_id;
        const peer=wolfExchanges.find(e=>e.window_id===window && e.provider!==reply.provider && e.seat!==reply.seat && reply.heard.includes(e.text));
        if(!peer)continue;
        const opening=wolfDiscussion.findIndex(a=>a.window_id===window && a.action==='game_chat' && a.seat===peer.seat && a.text===peer.text);
        if(opening<0)continue;
        const response=wolfDiscussion.findIndex((a,i)=>i>opening && a.window_id===window && a.action==='game_chat' && a.seat===reply.seat && a.text===reply.text);
        if(response<0)continue;
        const attacks=wolfDiscussion.slice(response+1).filter(a=>a.window_id===window && a.action==='use_skill');
        const target=seat=>attacks.filter(a=>a.seat===seat).at(-1)?.targets?.[0];
        if(Number.isInteger(target(peer.seat)) && target(peer.seat)===target(reply.seat))
            return {...campaign,wolves:[peer.seat,reply.seat],window,target:target(peer.seat)};
    }
    assert.fail('Two different providers must hear and answer a teammate and submit the same attack target in that window');
}
