import { actionKey, allowed } from '../protocol/actions';
import { object, type Action, type Fields, type Pair } from '../protocol/messages';
import { actions, seatName, skillName } from './game-labels';

const interrupts = new Set(['self_destruct', 'self_destruct_attack', 'duel']);
const order = ['decision', 'vote', 'end_speech', 'sheriff_candidacy', 'use_skill', 'pass'];
export function turnLabel(a: Action, phase?:string) {
    if (a.action === 'decision' && a.target !== undefined) return '协作 目标 ' + seatName(a.target) + ' 邀请 ' + a.decision_id;
    if (a.action === 'end_speech') return phase === 'last_words' ? '发表遗言' : '公开发言';
    if (a.skill) return skillName(a.skill);
    if (a.action === 'sheriff_candidacy') return a.standing?.includes(true) ? '竞选警长' : '退水';
    if (a.action === 'decision' && phase === 'badge_transfer') return '移交警徽';
    if (a.action === 'decision' && phase === 'speech_order') return '选择发言方向';
    return actions[a.action] ?? a.action;
}
type Draft = {targets:number[]; helpers:number[]; choice:string; skill:string; pickingHelpers:boolean};
const empty = ():Draft => ({targets:[],helpers:[],choice:'',skill:'',pickingHelpers:false});

/** One instance per game window. Always validate drafts against the latest paired snapshot. */
export class TableTurn {
    private signupSequence?: string;
    constructor(private pair:()=>Pair, private scope:string) {
        try {
            const saved=JSON.parse(sessionStorage.getItem('lycan:turn-selection') ?? 'null');
            if (!object(saved) || saved.scope!==scope || !object(saved.drafts)) return;
            if (typeof saved.selected==='string') this.selected=saved.selected;
            if (typeof saved.signupSequence==='string') this.signupSequence=saved.signupSequence;
            this.collapsed=!!this.selected && saved.collapsed===true;
            for (const [key,d] of Object.entries(saved.drafts)) {
                if (!object(d) || !Array.isArray(d.targets) || !Array.isArray(d.helpers)) continue;
                this.drafts[key]={targets:d.targets.filter(Number.isInteger),helpers:d.helpers.filter(Number.isInteger),
                    choice:typeof d.choice==='string' ? d.choice : '', skill:typeof d.skill==='string' ? d.skill : '',
                    pickingHelpers:d.pickingHelpers===true};
            }
        } catch { /* Browser storage is optional. */ }
    }
    private save() {
        try { sessionStorage.setItem('lycan:turn-selection',JSON.stringify({scope:this.scope,selected:this.selected,collapsed:this.collapsed,drafts:this.drafts,signupSequence:this.signupSequence})); }
        catch { /* Continue with this window's in-memory selection. */ }
    }
    reconcile(available:Action[]) {
        let changed=false;
        for (const [key,draft] of Object.entries(this.drafts)) {
            const a=available.find(item=>actionKey(item)===key);
            if (!a) {delete this.drafts[key]; changed=true; continue;}
            const targets=draft.targets.filter(s=>a.candidates?.includes(s)).slice(0,a.action==='vote' ? 1 : a.max_targets ?? 0);
            const helpers=draft.helpers.filter(s=>a.helpers?.includes(s)).slice(0,a.helper_count ?? 0);
            const choice=a.choices?.includes(draft.choice) ? draft.choice : '';
            const skill=a.selected_skills?.includes(draft.skill) ? draft.skill : '';
            if (targets.length!==draft.targets.length || helpers.length!==draft.helpers.length || choice!==draft.choice || skill!==draft.skill) {
                this.drafts[key]={...draft,targets,helpers,choice,skill}; changed=true;
            }
        }
        if (this.selected && !this.tasks.some(item=>actionKey(item)===this.selected)) {this.selected=''; this.collapsed=false; changed=true;}
        const hand=this.pair().self.current_game;
        if (hand?.last_sequence!=null && hand.last_sequence!==this.signupSequence && hand.submitted?.some(s=>s.action==='sheriff_candidacy')) {
            // Fold once per confirmed signup so reopening it to change the answer survives later snapshots.
            this.signupSequence=hand.last_sequence;
            const active=this.active;
            if (active?.action==='sheriff_candidacy') {this.selected=actionKey(active); this.collapsed=true;}
            changed=true;
        }
        if (changed) this.save();
    }
    label(a:Action) {return turnLabel(a,this.pair().room.current_game?.phase);}
    collapsed = $state(false);
    private selected = $state('');
    private drafts = $state<Record<string,Draft>>({});
    get tasks() {
        const all = this.pair().self.actions;
        return all.filter(a => order.includes(a.action) && (a.action !== 'pass' || !all.some(b => b.action === 'use_skill')))
            .sort((a,b)=>order.indexOf(a.action)-order.indexOf(b.action));
    }
    get active() {
        return this.tasks.find(a=>actionKey(a) === this.selected) ?? this.tasks.find(a =>
            !(a.action === 'use_skill' && interrupts.has(a.skill ?? '')) &&
            !(a.action === 'sheriff_candidacy' && !a.standing?.includes(true)));
    }
    expanded(a:Action) {
        const current=this.active;
        return !this.collapsed && !!current && actionKey(a)===actionKey(current);
    }
    open(a:Action) {
        this.selected=actionKey(a);
        this.collapsed=false;
        this.save();
    }
    toggleAbility(a:Action) {
        const wasExpanded=this.expanded(a);
        this.selected=actionKey(a);
        this.collapsed=wasExpanded;
        this.save();
    }
    private get draft() { return this.drafts[this.active ? actionKey(this.active) : ''] ?? empty(); }
    private change(fields:Partial<Draft>) {
        if (this.active) {this.drafts[actionKey(this.active)] = {...this.draft,...fields}; this.save();}
    }
    get targets() { return this.draft.targets.filter(s=>this.active?.candidates?.includes(s)); }
    get helpers() { return this.draft.helpers.filter(s=>this.active?.helpers?.includes(s)); }
    get pickingHelpers() { return !!this.active?.helper_count && this.draft.pickingHelpers; }
    pickGroup(helpers:boolean) { this.change({pickingHelpers:helpers}); }
    eligible(seat:number) { return !this.collapsed && !!(this.pickingHelpers ? this.active?.helpers : this.active?.candidates)?.includes(seat); }
    picked(seat:number) { return !this.collapsed && (this.pickingHelpers ? this.helpers : this.targets).includes(seat); }
    toggle(seat:number) {
        const a = this.active;
        if (!a || !this.eligible(seat)) return;
        const previous = this.pickingHelpers ? this.helpers : this.targets;
        const limit = this.pickingHelpers ? a.helper_count! : a.action === 'vote' ? 1 : a.max_targets ?? 0;
        const next = previous.includes(seat) ? previous.filter(s=>s!==seat) :
            limit === 1 ? [seat] : previous.length < limit ? [...previous,seat] : previous;
        this.change(this.pickingHelpers ? {helpers:next} : {targets:next});
    }
    choose(value:string) { this.change({choice:value}); }
    chooseSkill(value:string) { this.change({skill:value}); }
    get skill() { return this.active?.selected_skills?.includes(this.draft.skill) ? this.draft.skill : ''; }
    get choice() {
        const options = this.active?.choices ?? [];
        return options.includes('accept') ? 'accept' : this.draft.choice!=='reject' && options.includes(this.draft.choice) ? this.draft.choice : '';
    }
    get accept():Fields|null {
        const a=this.active;
        switch (a?.action) {
            case 'use_skill': return {targets:this.targets,...(a.helper_count ? {helpers:this.helpers} : {}),
                ...(a.selected_skills ? {selected_skill:this.skill} : {})};
            case 'vote': return {target:this.targets[0]};
            case 'decision': return {choice:this.choice,targets:this.targets};
            case 'sheriff_candidacy': return {standing:a.standing?.includes(true) ?? false};
            default: return null;
        }
    }
    get skip():{action:Action;args:Fields;label:string}|undefined {
        const a=this.active;
        if (!a) return;
        switch (a.action) {
            case 'end_speech': return {action:a,args:{},label:'结束发言'};
            case 'vote': return {action:a,args:{target:null},label:'弃权'};
            case 'sheriff_candidacy': if (a.standing?.includes(true)) return {action:a,args:{standing:false},label:'不上警'}; break;
            case 'decision': return {action:a,args:{choice:'reject',targets:[]},label:a.target !== undefined ? '拒绝邀请' : '放弃'};
            case 'pass': case 'use_skill': {
                const pass=this.pair().self.actions.find(item=>item.action === 'pass');
                if (pass) return {action:pass,args:{},label:'放弃本窗剩余行动'};
            }
        }
    }
    valid(a:Action,args:Fields) { return !!allowed(this.pair(),a,args); }
}
