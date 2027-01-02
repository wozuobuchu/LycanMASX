import { t, uiLanguage } from '../i18n/ui.ts';
import { translator } from '../i18n/index.ts';
import { dreamReport, skillDecision } from '../data/skill-decisions.ts';
import { skillIndex } from './catalog.ts';
import { actionKey, allowed, isSpeechSkill } from '../protocol/actions';
import { object, type Action, type Fields, type Pair } from '../protocol/messages';
import { actionKeys, seatName, skillName } from './game-labels';

const priority = new Map(['decision','vote','end_speech','sheriff_candidacy','use_skill','pass'].map((key,i) => [key,i]));
export function turnLabel(a: Action, phase?:string, language=uiLanguage()) {
    const text = translator(language);
    if (a.action === 'decision' && phase === 'collaboration' && a.target !== undefined)
        return text('teamInvite', {target:seatName(a.target,text), id:a.decision_id});
    const decision = a.action === 'decision' && skillDecision(phase);
    if (decision) return text(decision.title);
    if (a.action === 'end_speech') return phase === 'last_words' ? text('giveLastWords') : text('publicSpeech');
    if (a.skill) return skillName(a.skill,language);
    if (a.action === 'sheriff_candidacy') return a.standing?.includes(true) ? text('runForSheriff') : text('withdraw');
    if (a.action === 'decision' && phase === 'badge_transfer') return text('transferBadge');
    if (a.action === 'decision' && phase === 'speech_order') return text('speakOrder');
    return Object.hasOwn(actionKeys,a.action) ? text(actionKeys[a.action as keyof typeof actionKeys]) : a.action;
}
type Draft = {targets:number[]; helpers:number[]; choice:string; skill:string; pickingHelpers:boolean};
const empty = ():Draft => ({targets:[],helpers:[],choice:'',skill:'',pickingHelpers:false});

/** One instance per game window. Always validate drafts against the latest paired snapshot. */
export class TableTurn {
    constructor(private pair:()=>Pair, private scope:string) {
        try {
            const saved=JSON.parse(sessionStorage.getItem('lycan:turn-selection') ?? 'null');
            if (!object(saved) || saved.scope!==scope || !object(saved.drafts)) return;
            if (typeof saved.selected==='string') this.selected=saved.selected;
            for (const [key,d] of Object.entries(saved.drafts)) {
                if (!object(d) || !Array.isArray(d.targets) || !Array.isArray(d.helpers)) continue;
                this.drafts[key]={targets:d.targets.filter(Number.isInteger),helpers:d.helpers.filter(Number.isInteger),
                    choice:typeof d.choice==='string' ? d.choice : '', skill:typeof d.skill==='string' ? d.skill : '',
                    pickingHelpers:d.pickingHelpers===true};
            }
        } catch { /* Browser storage is optional. */ }
    }
    private save() {
        try { sessionStorage.setItem('lycan:turn-selection',JSON.stringify({scope:this.scope,selected:this.selected,drafts:this.drafts})); }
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
        if (this.selected && !this.tasks.some(item=>actionKey(item)===this.selected)) {this.selected=''; changed=true;}
        if (changed) this.save();
    }
    private get phase() {return this.pair().room.current_game?.phase;}
    get decision() {return this.active?.action === 'decision' ? skillDecision(this.phase) : undefined;}
    get dream() {return this.decision && dreamReport(this.pair());}
    get dayGuard() {return this.active?.skill === 'awakened_protect' && isSpeechSkill(this.active,this.phase);}
    get invitation() {return this.phase === 'collaboration' && this.active?.action === 'decision' && this.active.target !== undefined;}
    label(a:Action,language=uiLanguage()) {return turnLabel(a,this.phase,language);}
    private selected = $state('');
    showingRecord = $state(false);
    private drafts = $state<Record<string,Draft>>({});
    readonly tasks = $derived.by(() => {
        const all = this.pair().self.actions;
        const hasSkill = all.some(a => a.action === 'use_skill');
        return all.filter(a => priority.has(a.action) && !(a.action === 'pass' && hasSkill))
            .sort((a,b) => priority.get(a.action)! - priority.get(b.action)! ||
                skillIndex.compare(a.skill ?? '',b.skill ?? ''));
    });
    readonly active = $derived(this.tasks.find(a => actionKey(a) === this.selected) ?? this.tasks.find(a =>
        !isSpeechSkill(a,this.phase) && !(a.action === 'sheriff_candidacy' && !a.standing?.includes(true))));
    isActive(a:Action) {
        const current=this.active;
        return !!current && actionKey(a)===actionKey(current);
    }
    open(a:Action) {
        this.showingRecord=false;
        this.selected=actionKey(a);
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
    eligible(seat:number) { return !!(this.pickingHelpers ? this.active?.helpers : this.active?.candidates)?.includes(seat); }
    picked(seat:number) { return (this.pickingHelpers ? this.helpers : this.targets).includes(seat); }
    toggle(seat:number) {
        const a = this.active;
        if (!a || !this.eligible(seat)) return;
        this.showingRecord=false;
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
            case 'end_speech': return {action:a,args:{},label:t('endTalk')};
            case 'vote': return {action:a,args:{target:null},label:t('abstain')};
            case 'sheriff_candidacy': if (a.standing?.includes(true)) return {action:a,args:{standing:false},label:t('decline')}; break;
            case 'decision': return {action:a,args:{choice:'reject',targets:[]},
                label:this.invitation ? t('declineInvite') : t(this.decision?.reject ?? 'pass')};
            case 'pass': case 'use_skill': {
                const pass=this.pair().self.actions.find(item=>item.action === 'pass');
                if (pass) return {action:pass,args:{},label:t('passActions')};
            }
        }
    }
    valid(a:Action,args:Fields) { return !!allowed(this.pair(),a,args); }
}
