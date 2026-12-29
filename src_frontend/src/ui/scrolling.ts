/** Highlight the native thumb during wheel, touch and keyboard scrolling. */
export function watchScrolling() {
    const pending = new Map<Element, number>();
    function restore(element: Element) {
        element.removeAttribute('data-scrolling');
        pending.delete(element);
    }
    function scroll(event: Event) {
        const element = event.target === document ? document.documentElement : event.target;
        if (!(element instanceof Element)) return;
        const timer = pending.get(element);
        if (timer === undefined) element.setAttribute('data-scrolling', '');
        else window.clearTimeout(timer);
        pending.set(element, window.setTimeout(() => restore(element), 800));
    }
    // Element scroll events do not bubble. Only the actual scroll target gets a timer.
    document.addEventListener('scroll', scroll, {capture:true, passive:true});
    return () => {
        document.removeEventListener('scroll', scroll, true);
        for (const [element, timer] of pending) {
            window.clearTimeout(timer);
            restore(element);
        }
    };
}
