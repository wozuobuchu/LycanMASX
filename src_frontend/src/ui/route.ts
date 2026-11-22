export const views = { login: '登录', lobby: '大厅', table: '牌桌', replay: '复盘' } as const;
export const panels = { help: '帮助', guide: '图鉴', ai: 'AI 管理' } as const;
export type View = keyof typeof views;
export type Panel = keyof typeof panels;

export type GuideSection = 'roles' | 'templates';

export function routeHref(view: View, panel?: Panel, section: GuideSection = 'roles'): string {
    if (!panel) return '#/' + view;
    const query = new URLSearchParams({ panel });
    if (panel === 'guide' && section === 'templates') query.set('section', section);
    return '#/' + view + '?' + query;
}

export function readRoute(hash: string): { view: View; panel?: Panel; section: GuideSection } {
    const [path, query] = hash.replace(/^#\/?/, '').split('?');
    const params = new URLSearchParams(query);
    const panel = params.get('panel') ?? '';
    return {
        view: Object.hasOwn(views, path) ? path as View : 'login',
        panel: Object.hasOwn(panels, panel) ? panel as Panel : undefined,
        section: panel === 'guide' && params.get('section') === 'templates' ? 'templates' : 'roles',
    };
}
