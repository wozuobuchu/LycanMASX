/** Let the container query choose the layout, including at fractional widths. */
export function observeTable(table:HTMLElement, heading:HTMLElement, roster:HTMLElement, compact:(value:boolean)=>void) {
    function measure() {
        const narrow = getComputedStyle(heading).getPropertyValue('--table-compact').trim() === '1';
        compact(narrow);
        if (narrow) {
            // Reserve the action card's row while the seats use the remaining viewport.
            const top = roster.getBoundingClientRect().top + window.scrollY;
            roster.style.setProperty('--roster-top',top+'px');
        } else roster.style.removeProperty('--roster-top');
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    // A new host name or member count can wrap without changing the table width.
    observer.observe(heading);
    window.addEventListener('resize',measure);
    return () => {
        observer.disconnect();
        window.removeEventListener('resize',measure);
    };
}
