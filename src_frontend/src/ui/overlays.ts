import { createContext } from 'svelte';

type Layer = 'tools'|'audience'|'chat';
type Surface = {
    element:HTMLElement;
    escape:(restoreFocus:boolean)=>void;
    outside:(target:Node)=>void;
};

export const [getConfirm, provideConfirm] = createContext<(message:()=>string)=>Promise<boolean>>();
export const [getOverlays, provideOverlays] = createContext<Overlays>();

/** One owner per app routes each gesture once. Native dialogs and popovers dismiss themselves. */
export class Overlays {
    private visible:Partial<Record<Layer,Surface>> = {};

    show(layer:Layer, surface:Surface) {
        this.visible[layer] = surface;
        return () => { delete this.visible[layer]; };
    }

    private get native() { return document.querySelector('dialog:modal, :popover-open'); }
    private get top() { return this.visible.tools ?? this.visible.audience ?? this.visible.chat; }
    get busy() { return !!this.native || !!this.top; }

    pointer(event:PointerEvent) {
        const top = this.top;
        if (!top || this.native || !(event.target instanceof Node) || top.element.contains(event.target)) return;
        top.outside(event.target);
    }

    key(event:KeyboardEvent) {
        if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || document.querySelector(':popover-open')) return;
        const modal = document.querySelector('dialog:modal');
        const {tools, audience, chat} = this.visible;
        const top = modal ? undefined : tools ?? audience;
        if (top) {
            event.preventDefault();
            // Moving focus out of the audience closes it. Do not dismiss two layers with one key.
            top.escape(top === audience || !audience?.element.contains(document.activeElement));
            return;
        }

        // Inside the hand drawer, close focused records before allowing the native dialog to cancel.
        const records = document.activeElement?.closest<HTMLDetailsElement>('details[open][data-escape-close]');
        if (records) {
            event.preventDefault();
            records.open = false;
            records.querySelector('summary')?.focus({preventScroll:true});
        } else if (!modal && chat?.element.contains(document.activeElement)) {
            event.preventDefault();
            chat.escape(true);
        }
    }
}
