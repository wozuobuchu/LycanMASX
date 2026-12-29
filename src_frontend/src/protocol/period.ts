import type { Fields } from './messages.ts';

export type Period = 'start' | `night/${number}` | `day/${number}`;

/** The night counter advances first. Dawn catches up before the sheriff campaign starts. */
export function periodOf({day, night}: Fields): Period | undefined {
    if (typeof day !== 'number' || typeof night !== 'number' || !Number.isSafeInteger(day) || !Number.isSafeInteger(night)
        || day < 0 || night < 1) return undefined;
    if (night === day + 1) return `night/${night}`;
    if (night === day) return `day/${day}`;
}
