import { players } from './table-preview.ts';
import { templates } from '../../src/data/catalog.ts';

// Only the wire boundary is simulated. The Release page still pairs and projects real snapshots.
export async function mirrorRoom(page, origin, {
    scene = 'result', watchers = 0, count = 6, empty = 0, invitations = [], spectatorHost = false, playerName, onKick, turn,
    roomOperations = ['leave_room'], remainingMs = 86_000, catalog,
} = {}) {
    const endpoint = origin.replace('http:', 'ws:') + '/ws/game';
    const wolf = scene === 'wolves';
    const night = scene === 'night' || wolf, day = scene === 'day';
    let running = night || day;
    const avatars = [29,2,14,9,3,0,240,241,13,16,24,7,25,21,18,243];
    const members = players.slice(0, count - empty + watchers).map(({name}, i) => ({
        user_id:String(i+1), name, avatar:avatars[i], seat:i<count-empty ? i : null,
        ready:scene === 'waiting' && i>0, online:true,
    }));
    if (playerName) members[0].name = playerName;
    if (spectatorHost) members.unshift({user_id:'17',name:'望月',avatar:4,seat:null,ready:false,online:true});
    const participants = members.filter(m=>m.seat!==null).map(({name,seat,user_id,avatar})=>({
        display_name:name, seat, user_id, avatar, alive:true,
    }));
    const deck = Object.fromEntries(templates.six_player_open.deck);
    deck.villager += count-6;
    const configuration = {deck,rules:{
        victory:'eliminate_faction', sheriff:false, sheriff_badge_explosion:'single', reveal_eliminated_roles:true,
        public_ballots:true, first_night_attacks:true, first_night_charm:true, witch_self_save:'forbidden', guard_and_save:'die',
    }};
    const board = {game_id:'7', window_id:'3', day:night ? 0 : 1, night:1, configuration, participants,
        phase:night ? 'night_actions' : day ? 'day_speech' : 'finished', night_step:wolf ? 'wolves' : night ? 'seer' : undefined,
        sheriff:null, speaker:day ? 0 : null, badge_discarded:false, candidates:[], vote:null,
        speech:day ? {current:0,next:4,index:3,order:[1,2,3,0,4,5]} : null};
    const roles = ['seer','villager','hunter','werewolf','villager','werewolf'];
    const outcome = {reason:'victory',winning_players:['1','2','3','5'],winning_factions:[1],
        cards:participants.map(({user_id,seat})=>({user_id,seat,role:roles[seat]}))};
    const skill = {skill:'inspect_alignment', skill_instance_id:'1', source:{origin:'role'}};
    const hand = {role:wolf ? 'werewolf' : 'seer',faction:wolf ? 2 : 1,seat:0,last_sequence:null,submitted:[],knowledge:[],skills:wolf ? [] : [skill]};
    const idleActions = [{action:'spectate'},{action:'ready'},{action:'set_template'},{action:'spectator_chat'}];
    const chat = wolf ? {game:'read',faction:'write',collaboration:invitations.length ? 'write' : undefined}
        : {game:day ? 'write' : 'read'};
    const actions = wolf ? [{action:'game_chat',channel:'faction'}]
        : night ? [{action:'use_skill',...skill,candidates:[1,2,3,4,5],min_targets:1,max_targets:1},{action:'pass'}]
        : [{action:'game_chat',channel:'game'},{action:'end_speech'}];
    for (const decision_id of invitations) actions.push({action:'game_chat',channel:'collaboration',decision_id});
    if (turn) {
        board.phase=turn.phase;
        if (turn.hand) Object.assign(hand,turn.hand);
        if (turn.night_step) board.night_step=turn.night_step;
        configuration.rules.sheriff=turn.phase.startsWith('sheriff_') || turn.phase==='speech_order';
        actions.splice(0,actions.length,...turn.actions);
    }
    const lines = day ? [
        {event:'window_opened',day:1,night:1,phase:'day_speech',speaker:1},
        {sender:'2',text:'昨晚是平安夜。大家先说说各自的判断吧。'},
        {sender:'3',text:'我想先听 3 号聊聊，为什么怀疑 5 号？'},
        {sender:'4',text:'我不确定，先听听预言家的查验结果。'},
        {event:'window_opened',day:1,night:1,phase:'day_speech',speaker:0},
        {sender:'1',text:'我是预言家，昨晚查验了 2 号，是好人。'},
    ].map((row,i)=>({event:'chat',channel:'game',avatar:avatars[Number(row.sender)-1],...row,seq:String(i+1)})) : [];
    const privateLines = [];
    const stamp = {room_id:'12',game_id:running || scene==='result' ? '7' : null,window_id:running ? '3' : undefined,
        public_seq:String(lines.length),remaining_ms:running ? remainingMs : null};
    let send, disconnect, version = 0;
    function publish() {
        const pair = {...stamp,version:String(++version)};
        const finished = !running && stamp.game_id !== null;
        send({...pair,event:'room_snapshot',members,host_id:members[0].user_id,running,configuration,player_count:count,
            preset_key:count===6 ? 'six_player_open' : null, current_game:running ? board : null,
            start_requirements:{satisfied:false,empty_seats:Array.from({length:empty},(_,i)=>count-empty+i),offline_seats:[],unready_seats:[0]},
            last_result:finished ? {...board,phase:'finished',speaker:null,speech:null,outcome} : null});
        send({...pair,event:'private_snapshot',user_id:'1',seat:0,private_seq:String(privateLines.length),private_stream_id:'5',
            room_operations:[...roomOperations.map(op=>({op})),...onKick ? [{op:'kick_member',target_ids:members.slice(1).map(m=>m.user_id)}] : []],
            chat:running ? chat : {spectator:'write'},
            actions:running ? actions : idleActions,current_game:running ? hand : null,last_result:finished ? hand : null});
    }
    await page.routeWebSocket(endpoint, socket=>{
        send = fields => socket.send(JSON.stringify(fields));
        disconnect = () => { send = () => {}; return socket.close(); };
        socket.onMessage(raw=>{
            const {op, request_id, target_id, data} = JSON.parse(String(raw));
            if (op==='kick_member') onKick?.(target_id);
            send({op,request_id,ok:true,user_id:'1',room_id:'12',after_version:String(version),catalog:data?.action==='template_catalog' ? catalog : undefined});
            if (op==='sync_events') {
                for (const stream of ['public','private']) send({...stamp,version:String(version+1),stream,event:'sync_batch',
                    private_stream_id:stream==='private' ? '5' : undefined,water:stream==='public' ? stamp.public_seq : String(privateLines.length),
                    events:stream==='public' ? lines : privateLines,truncated:false});
                publish();
            } else if (op==='room_snapshot' || (op==='reconnect' && version>0)) publish();
        });
        send({event:'hello',connection_id:'1',max_message_bytes:8192,max_chat_codepoints:500,max_chat_bytes:2048});
    });
    await page.addInitScript(endpoint=>{
        sessionStorage.setItem('lycan:server',endpoint);
        sessionStorage.setItem('lycan:user:'+endpoint,'1');
        const key=JSON.stringify(['lycan:human',endpoint,'1']);
        if (!sessionStorage.getItem(key)) sessionStorage.setItem(key,JSON.stringify({
            user_id:'1',token:'a'.repeat(64),recordingKey:crypto.randomUUID(),
        }));
    }, endpoint);
    await page.goto(origin);
    await page.waitForURL('**/#/table');
    publish();
    await page.locator('.live-board').waitFor();
    function announce(event) {
        const personal = event.event==='knowledge', log = personal ? privateLines : lines;
        const next = {...event,seq:String(log.length+1)};
        log.push(next);
        if (personal) {
            const {event:_,...report} = event;
            hand.knowledge.push(report);
        } else stamp.public_seq = next.seq;
        send({...stamp,event:'event_batch',version:String(version+1),stream:personal ? 'private' : 'public',
            private_stream_id:personal ? '5' : undefined,water:next.seq,events:[next],truncated:false});
        publish();
    }
    return {
        announce,
        disconnect: () => disconnect(),
        seatWatcher() {
            members.find(m=>m.seat===null).seat=count-empty;
            empty--;
            publish();
        },
        hostLeaves() {
            members.shift();
            publish();
        },
        settle() {
            running = false;
            stamp.remaining_ms = null;
            announce({event:'game_ended',...outcome});
        },
    };
}
