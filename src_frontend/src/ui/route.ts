import { localized } from '../i18n/ui.ts';
export const views = localized({ login:'login', lobby:'lobbyTab', table:'table', replay:'replayTab' });
export const panels = localized({ help:'help', guide:'guideTab', ai:'ai' });
export type View = keyof typeof views;
export type Panel = keyof typeof panels;
export type GuideSection = 'roles' | 'templates';

export function routeHref(view: View, panel?: Panel, section: GuideSection = 'roles') {
    const query = new URLSearchParams();
    if (panel) query.set('panel', panel);
    if (panel === 'guide' && section === 'templates') query.set('section', section);
    return '#/' + view + (query.size ? '?' + query : '');
}

export function readRoute(hash: string) {
    const [path, query] = hash.replace(/^#\/?/, '').split('?');
    const params = new URLSearchParams(query);
    const panel = params.get('panel') ?? '';
    return {view: Object.hasOwn(views, path) ? path as View : 'login' as const,
        panel: Object.hasOwn(panels, panel) ? panel as Panel : undefined,
        section: panel === 'guide' && params.get('section') === 'templates' ? 'templates' as const : 'roles' as const};
}
