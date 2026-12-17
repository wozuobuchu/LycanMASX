import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { makeCatalog, typescript } from './catalog-data.mjs';
import { renderDocs } from './catalog-docs.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const published = '../docs/game-catalog.json';
const native = '../src_backend/build/release/cmake/game-catalog.json';
const protocol = '../src_backend/BACKEND_PROTOCOL.md';
const rules = '../src_backend/src/GAME_LOGIC/RULES.md';
const cards = 'assets/table/cards.svg', glyphs = 'assets/table/glyphs.svg';
const path = file => resolve(project, file);
const read = file => readFileSync(path(file), 'utf8');

// Stage beside each destination so a failed write cannot truncate an existing document.
export function writeChanges(files) {
    const pending = [];
    try {
        for (const [file, value] of files) {
            const target = path(file);
            const before = existsSync(target) ? read(file) : undefined;
            if (before === value) continue;
            const temp = target + '.' + randomUUID() + '.tmp';
            pending.push({target, temp, before});
            writeFileSync(temp, value, {flag: 'wx'});
        }
        for (const item of pending) {
            renameSync(item.temp, item.target);
            item.replaced = true;
        }
    } catch (error) {
        const errors = [error];
        for (const {target, temp, before, replaced} of pending.reverse()) {
            try {
                if (!replaced) rmSync(temp, {force: true});
                else if (before === undefined) rmSync(target);
                else {
                    writeFileSync(temp, before, {flag: 'wx'});
                    renameSync(temp, target);
                }
            } catch (rollback) {
                errors.push(rollback);
            }
        }
        if (errors.length > 1) throw new AggregateError(errors, 'Catalog update and rollback failed');
        throw error;
    }
}

// Never let a stale native build from another branch replace the published contract implicitly.
export function generateCatalog(mode = 'build') {
    if (!['build', 'check', 'publish', 'docs'].includes(mode)) throw new Error('Unknown catalog mode ' + mode);
    const source = read(mode === 'publish' ? native : published);
    const facts = JSON.parse(source);
    const catalog = makeCatalog(facts, read(cards), read(glyphs));
    const output = 'build/catalog.ts';
    const module = typescript(catalog);
    if (mode === 'build') {
        mkdirSync(path('build'), {recursive: true});
        writeChanges([[output, module]]);
        return;
    }
    const docs = renderDocs(read(protocol), read(rules), facts, catalog);
    if (mode === 'check') {
        if (read(output) !== module) throw new Error('Stale frontend catalog. Run build-release first.');
        if (read(protocol) !== docs.protocol || read(rules) !== docs.rules)
            throw new Error('Stale catalog tables. Run node --run catalog:docs in src_frontend.');
        return;
    }
    const changes = [[protocol, docs.protocol], [rules, docs.rules]];
    if (mode === 'publish') changes.push([published, source]);
    writeChanges(changes);
}

export const catalogInputs = [published, cards, glyphs].map(path);
