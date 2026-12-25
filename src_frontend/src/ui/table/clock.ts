/** Only wake at a displayed second boundary. Always read the absolute deadline after a pause. */
export function observeClock(deadline:number|null, show:(seconds:number|null)=>void) {
    if (deadline === null) {
        show(null);
        return;
    }
    const end = deadline;
    let timer:ReturnType<typeof setTimeout> | undefined;
    function refresh() {
        clearTimeout(timer);
        const remaining = Math.max(0,end - performance.now());
        const seconds = Math.ceil(remaining/1000);
        show(seconds);
        if (seconds && !document.hidden)
            timer = setTimeout(refresh,Math.ceil(remaining - (seconds-1)*1000));
    }
    refresh();
    document.addEventListener('visibilitychange',refresh);
    return () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange',refresh);
    };
}
