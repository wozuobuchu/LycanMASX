import test from 'node:test';
import assert from 'node:assert/strict';
import { languages, languageNames, dictionaries } from '../../src/i18n/index.ts';
import { openReleaseBrowser } from '../release-browser.mjs';
import { mirrorRoom } from '../fixtures/mirror-room.mjs';
import { sampleCourt } from '../room-browser.mjs';

const globe='[data-language="ui"]', picker='[data-language="ai"]';
const settled=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
async function prefer(page,value) {
    await page.evaluate(tag=>{
        Object.defineProperty(navigator,'languages',{value:['fr',tag],configurable:true});
        window.dispatchEvent(new Event('languagechange'));
    },value);
    await page.evaluate(settled);
}

test('the language menu uses native names, follows browser changes and consumes clicks and Escape',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{locale:'zh-TW',reducedMotion:'reduce',hasTouch:true});
    const page=await context.newPage();
    await page.goto(origin);
    const lang=()=>page.locator('html').getAttribute('lang');
    const trigger=page.locator(globe), menu=page.getByRole('menu'), choices=menu.getByRole('menuitemradio');
    await page.locator('#tool-handle').tap();
    assert.equal(await lang(),'zh-Hant');
    await trigger.focus();
    await page.keyboard.press('Enter');
    assert.equal(await choices.count(),5);
    assert.equal(await choices.first().evaluate(el=>el===document.activeElement),true);
    for (const [i,code] of languages.entries()) {
        assert.ok((await choices.nth(i+1).innerText()).includes(languageNames[code]));
    }
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Space');
    assert.equal(await lang(),'en');
    assert.equal(await page.title(),dictionaries.en.messages.gameTitle);
    assert.equal(await trigger.evaluate(el=>el===document.activeElement),true);
    await prefer(page,'ja');
    assert.equal(await lang(),'en');
    await page.reload();
    await page.locator('#tool-handle').tap();
    assert.equal(await lang(),'en');
    for(const [width,height] of [[700,550],[701,550],[568,320],[320,240],[844,390]]) {
        await page.setViewportSize({width,height});
        await trigger.tap();
        const box=await menu.boundingBox();
        const target=await trigger.boundingBox();
        assert.deepEqual([target.width,target.height],[44,44]);
        assert.ok(box.x>=8 && box.y>=8 && box.x+box.width<=width-8 && box.y+box.height<=height-8,JSON.stringify(box));
        await page.keyboard.press('Home');
        await page.keyboard.press('Escape');
        assert.equal(await menu.isVisible(),false);
        assert.equal(await lang(),'en');
        assert.ok(await trigger.isVisible());
    }
    await trigger.tap();
    await page.touchscreen.tap(312,12);
    assert.equal(await menu.isVisible(),false);
    assert.ok(await trigger.isVisible());
    await trigger.tap();
    await choices.first().tap();
    assert.equal(await lang(),'zh-Hant');
    await prefer(page,'ja');
    assert.equal(await lang(),'ja');
});

test('manual choice works without storage, and each cold start uses the browser locale',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    for (const code of languages) {
        const page=await context.newPage();
        await page.addInitScript(tag=>{
            Object.defineProperty(navigator,'languages',{value:[tag]});
            for (const key of ['localStorage','sessionStorage'])
                Object.defineProperty(window,key,{get(){throw new Error('unavailable');}});
        },code);
        await page.goto(origin);
        await page.locator('#tool-handle').click();
        assert.equal(await page.title(),dictionaries[code].messages.gameTitle);
        assert.equal(await page.locator('html').getAttribute('lang'),code);
        await page.locator(globe).click();
        await page.getByRole('menuitemradio').nth(3).click();
        assert.equal(await page.locator('html').getAttribute('lang'),'en');
        await page.close();
    }
});

test('profile language defaults at creation, persists and stays independent while editing and copying',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{locale:'ja',reducedMotion:'reduce'});
    const page=await context.newPage();
    await page.goto(origin+'/#/login?panel=ai');
    const profile=page.locator(picker);
    await page.locator('#add-ai').click();
    assert.ok((await profile.innerText()).includes('JA'));
    const box=await profile.boundingBox();
    assert.deepEqual([box.width,box.height],[60,44]);
    await page.locator('.editor input').first().fill('望月');
    await page.locator('.editor .accent-button').click();
    await page.locator('.manager .notice').waitFor();
    await prefer(page,'zh-CN');
    await compareLabels(page,'profile validation',320,640);
    await page.setViewportSize({width:1280,height:720});
    await prefer(page,'en');
    assert.equal(await page.locator('.manager .notice').innerText(),dictionaries.en.messages.enterA116Byte);
    await page.locator('.editor input[type=password]').fill('fake-key');
    await profile.click();
    const choices=page.getByRole('menuitemradio');
    assert.equal(await choices.count(),4);
    await choices.nth(2).click();
    await prefer(page,'zh-CN');
    assert.ok((await profile.innerText()).includes('EN'));
    assert.equal(await page.locator('.editor input').first().inputValue(),'望月');
    await page.locator('.editor .accent-button').click();
    await page.locator('.profile').waitFor();
    await page.reload();
    await page.locator('.profile').click();
    assert.ok((await profile.innerText()).includes('EN'));
    let body;
    await context.route('https://api.deepseek.com/**',async route=>{
        body=route.request().postDataJSON();
        await route.fulfill({status:401,json:{error:{message:'mock'}}});
    });
    await page.locator('.profile-detail .accent-button').click();
    const notice=page.locator('[data-probe-passed=false]');
    await notice.waitFor();
    assert.ok(JSON.stringify(body).includes(dictionaries.en.messages.echoSystem));
    assert.ok((await notice.innerText()).includes(dictionaries.ja.messages.authenticationOrPermissionDenied));
    await prefer(page,'zh-TW');
    assert.ok((await notice.innerText()).includes(dictionaries['zh-Hant'].messages.authenticationOrPermissionDenied));
    await prefer(page,'ja');
    await profile.click();
    await choices.nth(1).click();
    await page.locator('.editor .ai-actions button').last().click();
    await page.locator('.profile').click();
    assert.ok((await profile.innerText()).includes('EN'));
    await page.locator('.profile-detail .ai-actions button').nth(2).click();
    assert.ok((await profile.innerText()).includes('EN'));
    await page.locator('.editor .ai-actions button').last().click();
    await page.locator('#add-ai').click();
    assert.ok((await profile.innerText()).includes('JA'));
});

const layout=()=>[...document.querySelectorAll('main *,header *, .room-dock *, .live-board *')].flatMap(el=>{
    if(!(el instanceof HTMLElement)) return [];
    const {x,y,width,height}=el.getBoundingClientRect();
    if (!width || !height) return [];
    return [[el.id || el.localName+'.'+el.className,x,y,width,height]];
});

async function compareLabels(page,scene,width,height) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    await page.evaluate(settled);
    await page.waitForTimeout(90);
    const base=await page.evaluate(layout);
    for(const code of [...languages.slice(1),languages[0]]) {
        await prefer(page,code);
        const current=await page.evaluate(layout);
        const differences=current.flatMap((box,i)=>box.some((v,n)=>base[i]?.[n]!==v)?[[base[i],box]]:[]);
        assert.ok(current.length===base.length && !differences.length,
            scene+' '+width+' '+code+' '+JSON.stringify(differences.slice(0,4)));
    }
}

test('four languages preserve the geometry of navigation, panels, the court and every seat count',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const routes={cover:'',login:'#/lobby',help:'#/login?panel=help',guide:'#/login?panel=guide',ai:'#/login?panel=ai',replay:'#/replay'};
    const scenes=[...Object.keys(routes),'waiting','day','night','wolves','result'];
    for(const scene of scenes) {
        const page=await context.newPage();
        // Compare the same point in the countdown, independently of test machine load.
        await page.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>1000}));
        if(scene in routes) await page.goto(origin+'/'+routes[scene],{waitUntil:'networkidle'});
        else await mirrorRoom(page,origin,{scene,playerName:'望月'});
        await page.addStyleTag({content:'* {animation:none!important;transition:none!important}'});
        for(const [width,height] of [[1440,900],[320,640],[390,844],[568,320],[844,390],[700,550],[701,550],[900,650]]) {
            await compareLabels(page,scene,width,height);
            // Fixed controls from the unmodified b1b2fe4 short-name table.
            if (scene==='night' && (width===1440 || width===320)) {
                const heading=await page.locator('.table-heading').boundingBox();
                const accept=await page.locator('[data-accept]').boundingBox();
                assert.deepEqual([heading.x,heading.y,heading.width],width===320?[10,58,300]:[46,84,1348]);
                assert.deepEqual([accept.x,accept.width,accept.height],width===320?[188,114,44]:[1271,104,44]);
            }
        }
        await page.close();
    }
    for(let count=4;count<=16;count++) {
        const page=await context.newPage();
        await mirrorRoom(page,origin,{scene:'waiting',count,playerName:'W'.repeat(16)});
        for(const width of [899.625,900]) {
            await page.addStyleTag({content:'.live-table{width:'+width+'px!important} * {transition:none!important;animation:none!important}'});
            await compareLabels(page,'waiting-'+count,1280,820);
        }
        await page.close();
    }
});

test('switching in a private channel keeps selection and draft without moving the composer',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{viewport:{width:390,height:844},reducedMotion:'reduce'});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'wolves'});
    await page.getByRole('button',{name:'打开聊天'}).click();
    await page.locator('[data-chat-tab=faction]').click();
    const draft=page.locator('.composer textarea');
    await draft.fill('望月 · private');
    await draft.evaluate(el=>el.setSelectionRange(1,5));
    await sampleCourt(page,'.composer, .composer textarea, .send, [data-chat-tab]',async ()=>{
        for (const code of languages) await prefer(page,code);
    },0);
    assert.equal(await draft.inputValue(),'望月 · private');
    assert.deepEqual(await draft.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,1,5]);
    assert.equal(await page.locator('[data-chat-tab=faction]').getAttribute('aria-pressed'),'true');
});

test('localized overlay titles, guide text and seat stamps keep their frames',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:390,height:844}});
    const page=await context.newPage();
    await page.goto(origin+'/#/lobby');
    await page.locator('.avatar-trigger').click();
    await page.locator('.option').first().waitFor();
    await compareLabels(page,'avatars',390,844);
    await page.keyboard.press('Escape');
    await page.goto(origin+'/#/login?panel=help');
    await page.locator('.catalog-row h3 button').first().click();
    await compareLabels(page,'help dialog',390,844);
    await page.keyboard.press('Escape');
    await page.locator('#tool-guide').click();
    await page.locator('.role-card h3').first().waitFor();
    for(const code of languages) {
        await prefer(page,code);
        const clipped=await page.locator('.role-card h3 .caption-frame > bdi').evaluateAll(labels=>
            labels.filter(el=>el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1).map(el=>el.textContent));
        assert.deepEqual(clipped,[],code+' '+clipped.join(', '));
    }
    await prefer(page,'zh-CN');
    await page.locator('.guide-nav a').last().click();
    await page.locator('[data-template] h3 button').first().click();
    await compareLabels(page,'template dialog',390,844);
    const table=await context.newPage();
    await table.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>1000}));
    await mirrorRoom(table,origin,{scene:'night'});
    await table.locator('.member-more').nth(1).click();
    await table.locator('.mark-menu:popover-open').waitFor();
    await compareLabels(table,'marks',390,844);
    await table.locator('.mark-menu:popover-open .mark-options button').first().click();
    await compareLabels(table,'stamp',390,844);
    await table.locator('.main-nav a').first().click();
    await table.locator('.notice-stack .game-notice').first().waitFor();
    await compareLabels(table,'navigation warning',320,640);
});
