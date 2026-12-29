import { tick } from 'svelte';
import { getOverlays } from '../overlays';

type Drawer = 'chat'|'hand';
function display(dialog:HTMLDialogElement, mode:'closed'|'modal'|'inline') {
    if (mode === 'closed') dialog.close();
    else if (mode === 'inline') {
        if (dialog.matches(':modal')) dialog.close();
        dialog.open = true;
    } else if (!dialog.matches(':modal')) {
        dialog.open = false;
        dialog.showModal();
    }
}

/** Both layouts reuse the same two dialog elements and the same chat component. */
export class TableSheets {
    hand = $state<HTMLDialogElement>();
    chat = $state<HTMLDialogElement>();
    opener = $state<HTMLButtonElement>();
    drawer = $state<Drawer|null>(null);
    pinned = $state(false);
    folded = $state(true);
    private overlays = getOverlays();
    private compact:() => boolean;

    constructor(compact:()=>boolean) {
        this.compact = compact;
        $effect(() => {
            if (compact()) {
                this.folded = true;
                this.pinned = false;
            } else this.drawer = null;
        });
        $effect(() => {
            if (this.hand) display(this.hand,!compact() ? 'inline' : this.drawer === 'hand' ? 'modal' : 'closed');
            if (this.chat) display(this.chat,!this.chatVisible ? 'closed' : compact() ? 'modal' : 'inline');
        });
        $effect(() => {
            const element = this.chat;
            if (element && !compact() && !this.folded) return this.overlays.show('chat',{
                element,
                escape:this.foldChat,
                outside:() => { if (!this.pinned) this.folded = true; },
            });
        });
    }

    get chatVisible() { return this.compact() ? this.drawer === 'chat' : !this.folded; }

    openChat() {
        if (this.compact()) this.drawer = 'chat';
        else this.folded = false;
    }

    suggestChat = (fold:boolean) => {
        if (fold) {
            if (this.drawer === 'chat') this.drawer = null;
            this.folded = true;
            return false;
        }
        if (this.chatVisible || this.drawer || this.overlays.busy) return false;
        this.openChat();
        return true;
    };

    foldChat = async () => {
        if (this.compact()) { this.drawer = null; return; }
        this.pinned = false;
        this.folded = true;
        await tick();
        this.opener?.focus({preventScroll:true});
    };

    expandChat = async () => {
        this.openChat();
        await tick();
        this.chat?.querySelector<HTMLButtonElement>('[data-chat-tab][aria-pressed=true]')?.focus({preventScroll:true});
    };
}
