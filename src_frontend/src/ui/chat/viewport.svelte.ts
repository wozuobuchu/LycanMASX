import { tick } from 'svelte';

/** The same list stays mounted when switching between a floating panel and a drawer. */
export class ChatViewport {
    atBottom = $state(true);
    private readingOffset = 0;

    remember(box:HTMLElement) {
        // A hidden dialog can still receive the last scroll event.
        if (!box.clientHeight) return;
        this.readingOffset = box.scrollTop;
        this.atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    }

    bottom(box:HTMLElement) {
        this.atBottom = true;
        box.scrollTop = box.scrollHeight;
    }

    // Keep the first visible event at the same offset when judge/system labels change.
    async keepLine(box:HTMLElement) {
        const top=box.getBoundingClientRect().top;
        const line=[...box.children].find(el=>el.getBoundingClientRect().bottom>top);
        const offset=line?.getBoundingClientRect().top;
        await tick();
        if (!box.clientHeight) return;
        if (this.atBottom) this.bottom(box);
        else if (line?.isConnected && offset!==undefined) {
            box.scrollTop+=line.getBoundingClientRect().top-offset;
            this.remember(box);
        }
    }

    observe(box:HTMLElement) {
        // The composer can grow without changing the messages.
        const observer = new ResizeObserver(() => {
            if (box.clientHeight && this.atBottom) this.bottom(box);
        });
        observer.observe(box);
        void tick().then(() => {
            if (box.clientHeight && !this.atBottom) box.scrollTop = this.readingOffset;
        });
        return () => observer.disconnect();
    }
}

export function revealTab(strip:HTMLElement, key:string) {
    // The initial notification runs after a newly opened drawer is measurable.
    const observer = new ResizeObserver(() => {
        const current = strip.querySelector<HTMLElement>('button[aria-pressed="true"]');
        if (!current || current.dataset.chatTab !== key) return;
        const item = current.getBoundingClientRect(), viewport = strip.getBoundingClientRect();
        if (item.left < viewport.left) strip.scrollLeft += item.left - viewport.left;
        else if (item.right > viewport.right) strip.scrollLeft += item.right - viewport.right;
    });
    observer.observe(strip);
    return () => observer.disconnect();
}

export function scrollTabs(e:WheelEvent & {currentTarget:HTMLElement}) {
    const strip = e.currentTarget;
    if (e.ctrlKey || e.shiftKey || e.deltaX || strip.scrollWidth <= strip.clientWidth) return;
    const previous = strip.scrollLeft;
    strip.scrollLeft += e.deltaY * (e.deltaMode === 0 ? 1 : 32);
    if (strip.scrollLeft !== previous) e.preventDefault();
}
