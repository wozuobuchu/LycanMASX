// Observe the fixed frame. Resizing the text inside it cannot resize the frame.
// Group measurements before writes to avoid a layout pass per translated label.
let observer: ResizeObserver | undefined;
function fit(entries:ResizeObserverEntry[]) {
    const labels = entries.filter(e=>e.contentRect.width).map(e=>e.target as HTMLElement);
    for (const label of labels) {
        label.style.removeProperty('font-size');
        label.style.removeProperty('letter-spacing');
        label.style.removeProperty('line-height');
    }
    const sizes = labels.map(label=>{
        const width = label.clientWidth;
        const wrapped = label.parentElement?.classList.contains('wrap');
        const height = label.clientHeight;
        if (wrapped ? height>=label.scrollHeight : width>=label.scrollWidth) return;
        const style = getComputedStyle(label);
        const size = parseFloat(style.fontSize);
        if (wrapped) {
            const scaled = Math.max(Math.min(12,size),size*Math.sqrt(height/label.scrollHeight));
            return {size:scaled,line:scaled*1.3};
        }
        const spacing = parseFloat(style.letterSpacing) || 0;
        const natural = label.scrollWidth - spacing * (label.textContent?.length ?? 0);
        return {size:Math.min(size,Math.max(10,size * (width - .5) / natural)), line:label.clientHeight};
    });
    sizes.forEach((value,i)=>{
        if (!value) return;
        const style = labels[i].style;
        style.letterSpacing = 'normal';
        style.fontSize = value.size+'px';
        style.lineHeight = value.line+'px';
    });
}

export function fitCaption(content:string) {
    return (label:HTMLElement)=>{
        if (label.parentElement?.dataset.frame === content) return;
        observer ??= new ResizeObserver(fit);
        observer.observe(label);
        return ()=>{
            observer?.unobserve(label);
            label.style.removeProperty('font-size');
            label.style.removeProperty('letter-spacing');
            label.style.removeProperty('line-height');
        };
    };
}
