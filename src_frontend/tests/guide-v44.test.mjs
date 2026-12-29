import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogFor } from '../src/data/catalog.ts';
import { languages, translator } from '../src/i18n/index.ts';
import { openReleaseBrowser } from './release-browser.mjs';

const settled=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
async function checkText(container,selector,context) {
    const overflow=await container.locator(selector).evaluateAll(elements=>
        elements.filter(el=>el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1).map(el=>el.textContent));
    assert.deepEqual(overflow,[],context);
}

test('localized role cards reserve three lines and open full briefs and skill details',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    await page.goto(origin+'/#/login?panel=guide');
    const cards=page.locator('.role-card');
    await cards.first().waitFor();
    await page.evaluate(()=>document.fonts.ready);
    for (const [width,height] of [[1280,900],[390,844],[320,640]]) {
        await page.setViewportSize({width,height});
        let sizes;
        for (const language of languages) {
            await page.evaluate(tag=>{
                Object.defineProperty(navigator,'languages',{value:[tag],configurable:true});
                window.dispatchEvent(new Event('languagechange'));
            },language);
            await page.evaluate(settled);
            const {roles,skills}=catalogFor(language),tr=translator(language);
            const label=language+' '+width;
            assert.equal(await page.locator('html').getAttribute('lang'),language);
            const rows=await cards.evaluateAll(items=>items.map(card=>{
                const preview=card.querySelector('.ability-preview'),style=getComputedStyle(preview);
                return {
                    role:card.dataset.role,brief:preview.innerText,side:card.querySelector('small').innerText,
                    size:[card.clientWidth,card.clientHeight],font:style.fontSize,clamp:style.webkitLineClamp,
                    lines:preview.getBoundingClientRect().height/parseFloat(style.lineHeight),
                    overflow:style.overflowY,extra:preview.scrollHeight-preview.clientHeight,
                    fitsWidth:preview.scrollWidth<=preview.clientWidth+1,
                };
            }));
            assert.deepEqual(rows.map(r=>r.role),Object.keys(roles));
            for (const {role,brief,side,lines,clamp,overflow,fitsWidth,size,font} of rows) {
                assert.equal(brief,roles[role].brief);
                assert.equal(side,tr('side',{faction:roles[role].faction}));
                assert.ok(Math.abs(lines-3)<.01 && clamp==='3' && overflow==='hidden' && fitsWidth,label+' '+role);
                assert.deepEqual(size,rows[0].size,label+' '+role);
                assert.equal(font,rows[0].font);
            }
            if (language==='en' && width===320) {
                assert.ok(rows.find(r=>r.role==='witch').extra>1,'long brief is clamped');
                assert.ok(rows.find(r=>r.role==='villager').extra<=1,'short brief fits');
            }
            sizes??=rows.map(r=>r.size);
            assert.deepEqual(rows.map(r=>r.size),sizes,label);
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label);
            await checkText(cards,'.row-copy .caption-frame > bdi',label);

            const role=roles.witch;
            await page.locator('[data-role="witch"] h3 button').click();
            const dialog=page.getByRole('dialog',{name:role.name,exact:true});
            await dialog.waitFor();
            await page.evaluate(settled);
            assert.equal(await dialog.locator('.brief').innerText(),role.brief);
            assert.equal(await dialog.locator('.ability').innerText(),role.summary);
            assert.equal(await dialog.locator('.reference-play').innerText(),role.play);
            assert.deepEqual(await dialog.locator('dd').allInnerTexts(),role.nativeSkills.map(id=>skills[id].effect));
            assert.deepEqual(await dialog.locator('dt small').allInnerTexts(),role.nativeSkills.map(id=>skills[id].trigger));
            assert.deepEqual(await dialog.locator('dt bdi').allInnerTexts(),role.nativeSkills.map(id=>skills[id].name));
            await checkText(dialog,'header .caption-frame > bdi, .role-copy p, dt, dd',label);
            assert.ok(await dialog.locator('.folio').evaluate(el=>el.scrollWidth<=el.clientWidth+1),label);
            const box=await dialog.boundingBox();
            assert.ok(box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height+1,label);
            await page.keyboard.press('ArrowRight');
            assert.equal(await page.locator('.gallery .brief').innerText(),roles.hunter.brief);
            await page.keyboard.press('Escape');
            await page.locator('dialog.gallery').waitFor({state:'detached'});
        }
    }
});
