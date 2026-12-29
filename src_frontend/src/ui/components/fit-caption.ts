// A button can change while its siblings keep their text and don't fire ResizeObserver.
// Keep each width limit so the whole row can grow again when the longest label leaves.
type ButtonGroup = Map<HTMLElement,number>;
const groups = new WeakMap<Element,ButtonGroup>();
function buttonGroup(label:HTMLElement) {
    const button = label.parentElement?.parentElement;
    if (!(button instanceof HTMLButtonElement) || !button.parentElement) return;
    const row = button.parentElement;
    let group = groups.get(row);
    if (!group) groups.set(row,group = new Map());
    return group;
}

function sizeButtons(group:ButtonGroup) {
    const size = Math.min(...group.values());
    const constrained = Number.isFinite(size);
    for (const label of group.keys()) {
        label.style.fontSize = constrained ? size+'px' : '';
        label.style.letterSpacing = constrained ? 'normal' : '';
    }
}

function reset(label:HTMLElement) {
    label.style.fontSize = '';
    label.style.letterSpacing = '';
    label.style.lineHeight = '';
}

// Only the absolute text changes. Batch all reads before updating the groups.
let observer: ResizeObserver | undefined;
function fit(entries:ResizeObserverEntry[]) {
    const labels = entries.map(e=>e.target as HTMLElement);
    labels.forEach(reset);
    const sizes = labels.map(label=>{
        const width = label.clientWidth;
        if (!width) return;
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
    const changed = new Set<ButtonGroup>();
    sizes.forEach((value,i)=>{
        const group = buttonGroup(labels[i]);
        if (group) {
            group.set(labels[i],value?.size ?? Infinity);
            changed.add(group);
            return;
        }
        if (!value) return;
        const style = labels[i].style;
        style.letterSpacing = 'normal';
        style.fontSize = value.size+'px';
        style.lineHeight = value.line+'px';
    });
    changed.forEach(sizeButtons);
}

export function fitCaption(content:string) {
    return (label:HTMLElement)=>{
        const group = buttonGroup(label);
        if (!group && label.parentElement?.dataset.frame === content) return;
        observer ??= new ResizeObserver(fit);
        observer.observe(label);
        return ()=>{
            observer?.unobserve(label);
            reset(label);
            if (group?.delete(label)) sizeButtons(group);
        };
    };
}
