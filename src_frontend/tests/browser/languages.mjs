import test from 'node:test';
import assert from 'node:assert/strict';
import { languages, languageNames, dictionaries } from '../../src/i18n/index.ts';
import { openReleaseBrowser } from '../release-browser.mjs';
import { mirrorRoom } from '../fixtures/mirror-room.mjs';
import { sampleCourt } from '../room-browser.mjs';
import { addProfile, tab } from '../hosted-room.mjs';

const globe='[data-language="ui"]', picker='[data-language="ai"]';
const settled=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
async function prefer(page,value) {
    await page.evaluate(tag=>{
        Object.defineProperty(navigator,'languages',{value:['fr',tag],configurable:true});
        window.dispatchEvent(new Event('languagechange'));
    },value);
    await page.evaluate(settled);
}

test('the language menu retains native tooltips, follows browser changes and consumes clicks and Escape',async t=>{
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
        assert.equal(await choices.nth(i+1).getAttribute('title'),languageNames[code]);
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
        const ai=await page.locator('#tool-ai').boundingBox();
        assert.deepEqual([target.width,target.height],[ai.width,ai.height]);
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

test('LANG fits the tool rail and keeps all five choices tappable across phone rotations',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{isMobile:true,hasTouch:true,reducedMotion:'reduce'});
    const page=await context.newPage();
    await page.goto(origin);
    await page.locator('#tool-handle').tap();
    const rail=page.locator('#tool-rail'), trigger=rail.locator(globe), menu=page.getByRole('menu');
    assert.equal(await trigger.innerText(),'LANG');
    await trigger.tap();
    for (const [width,height] of [[390,844],[844,390],[320,568],[568,320],[320,240],[700,550],[701,550],[1366,768]]) {
        await page.setViewportSize({width,height});
        await page.evaluate(settled);
        const bar=await rail.boundingBox(), popup=await menu.boundingBox();
        assert.equal(bar.y,width<=700 ? 0 : (height-bar.height)/2);
        assert.ok(bar.y+bar.height<=height && popup.x>=bar.x+bar.width+8 && popup.x+popup.width<=width-8);
        assert.ok(popup.y>=8 && popup.y+popup.height<=height-8);
        const dimensions=await rail.locator(':scope > .tool-item').evaluateAll(items=>items.map(item=>{
            const {x,y,width,height}=item.getBoundingClientRect();
            return {x,y,width,height,icon:item.querySelector('.icon').getBoundingClientRect().width};
        }));
        assert.equal(dimensions.length,4);
        const last=dimensions.at(-1);
        assert.ok(last.width>=44 && last.height>=44 && last.y+last.height<=bar.y+bar.height);
        for (const [i,box] of dimensions.entries()) {
            assert.deepEqual({...box,y:last.y},last);
            if (i) assert.ok(dimensions[i-1].y+box.height<=box.y);
        }
        const visible=await menu.getByRole('menuitemradio').evaluateAll(items=>items.map(item=>{
            const {x,y,width,height}=item.getBoundingClientRect();
            return height>=44 && item.contains(document.elementFromPoint(x+width/2,y+height/2));
        }));
        assert.deepEqual(visible,[true,true,true,true,true],width+'x'+height);
    }
    await page.setViewportSize({width:320,height:240});
    await menu.getByText('JA',{exact:true}).tap();
    assert.equal(await page.locator('html').getAttribute('lang'),'ja');
    assert.ok(await trigger.isVisible());
    await page.locator('.tool-fold').tap();
    assert.ok(await trigger.isHidden());
});

test('UI and AI language choices use fixed abbreviations under every UI language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:360,height:740},hasTouch:true,isMobile:true});
    const page=await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    await page.locator('#add-ai').tap();
    const codes=['CHS','CHT','EN','JA'];
    const options=page.getByRole('menuitemradio').locator('bdi');
    for (const [i,language] of languages.entries()) {
        await page.locator(globe).tap();
        assert.deepEqual(await options.allTextContents(),['AUTO',...codes]);
        await options.nth(i+1).tap();
        assert.equal(await page.locator('html').getAttribute('lang'),language);
        await page.locator(picker).tap();
        assert.deepEqual(await options.allTextContents(),codes);
        await options.nth(i).tap();
        assert.equal(await page.locator(picker+' [lang=en]').textContent(),codes[i]);
    }
    await page.locator(globe).tap();
    await options.first().tap();
    assert.equal(await page.locator('html').getAttribute('lang'),'zh-Hans');
    assert.equal(await page.locator(picker+' [lang=en]').textContent(),'JA');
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

test('seat numbers and the speaker put the English sign first without moving the controls',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:1440,height:900}});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'day'});
    await page.locator('.orator').waitFor();
    await page.evaluate(()=>document.fonts.ready);
    const labels='.seat-head>b>span, .orator .signature>b>span';
    await sampleCourt(page,labels+', .seat-head .member-more',async()=>{
        for (const code of [...languages,'zh-Hans']) {
            await prefer(page,code);
            const text=await page.locator(labels).evaluateAll(nodes=>nodes.map(el=>{
                const unit=side=>getComputedStyle(el,side).content.replace(/^"|"$/g,'').replace(/^none$/,'');
                return unit('::before')+el.textContent+unit('::after');
            }));
            assert.equal(text.length,7);
            assert.deepEqual(text.sort(),[0,0,1,2,3,4,5].map(n=>code==='en'?'#0'+n:'0'+n+'席'));
        }
    },0);
});

test('turn drafts survive reload and language changes only for the same identity',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'night'});
    const target=page.locator('[data-target-seat="2"]');
    await target.click();
    assert.equal(await target.getAttribute('aria-pressed'),'true');
    await page.evaluate(()=>localStorage.setItem('lycan:language','en'));
    await page.reload();
    assert.equal(await target.getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('html').getAttribute('lang'),'en');
    await page.evaluate(()=>{
        const key=JSON.stringify(['lycan:human',sessionStorage.getItem('lycan:server'),'1']);
        sessionStorage.setItem(key,JSON.stringify({user_id:'1',token:'b'.repeat(64),recordingKey:crypto.randomUUID()}));
    });
    await page.reload();
    assert.equal(await target.getAttribute('aria-pressed'),'false');
});

test('registration, reconnect and logout work after switching languages with storage disabled',{timeout:20000},async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage(), errors=[], requests=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
        for (const key of ['localStorage','sessionStorage'])
            Object.defineProperty(window,key,{get(){throw new DOMException('Blocked','SecurityError');}});
    });
    const token='b'.repeat(64);
    let connection;
    const reconnected=Promise.withResolvers();
    await page.routeWebSocket('**/ws/game',socket=>{
        connection=socket;
        const send=data=>socket.send(JSON.stringify(data));
        socket.onMessage(raw=>{
            const request=JSON.parse(raw), {op,request_id}=request;
            requests.push(request);
            if (op==='reconnect') reconnected.resolve();
            const data=op==='list_rooms' ? {
                display_name:'Test',capacity:16,room_ids:[],member_counts:[],seated_counts:[],
                player_counts:[],spectator_counts:[],join_states:[],preset_keys:[],running:[],
            } : {user_id:'0',token:op==='register' ? token : undefined};
            send({op,request_id,ok:true,...data});
        });
        send({event:'hello',connection_id:'1',max_message_bytes:8192,max_chat_codepoints:500,max_chat_bytes:2048});
    });
    await page.goto(origin);
    await page.locator('#tool-handle').click();
    await page.locator(globe).click();
    await page.getByRole('menuitemradio').nth(3).click();
    await page.locator('.tool-fold').click();
    await page.locator('#enter-game').click();
    const nickname=page.locator('input[autocomplete=nickname]');
    await nickname.fill('Test');
    await page.getByRole('button',{name:dictionaries.en.messages.joinLobby}).click();
    const identity=page.locator('[data-user-id="0"]');
    await identity.waitFor();
    await connection.close();
    await reconnected.promise;
    await identity.waitFor();
    const login=requests.filter(r=>r.op==='register' || r.op==='reconnect');
    assert.deepEqual(login.map(r=>r.op),['register','reconnect']);
    assert.equal(login[1].token,token);
    await page.locator('.identity-logout').click();
    await page.locator('[data-confirm]').click();
    await nickname.waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'),'en');
    assert.deepEqual(errors,[]);
});

test('AI dispatch errors follow the UI language after a seat reconnects to another room',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{locale:'zh-CN',reducedMotion:'reduce'});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'waiting'});
    await page.goto(origin+'/#/table?panel=ai');
    await addProfile(page,1,'deepseek','mock-key');
    const user_id=String(1n<<57n);
    await page.locator('.profile').evaluate((button,user_id)=>{
        const key=JSON.stringify(['lycan:bot',sessionStorage.getItem('lycan:server'),button.id.slice('profile-'.length)]);
        sessionStorage.setItem(key,JSON.stringify({user_id,token:'b'.repeat(64),recordingKey:crypto.randomUUID()}));
    },user_id);
    await page.routeWebSocket('**/ws/game',socket=>{
        socket.onMessage(raw=>{
            const {op,request_id}=JSON.parse(raw);
            if (op==='reconnect') socket.send(JSON.stringify({op,request_id,ok:true,user_id,room_id:'13'}));
        });
        socket.send(JSON.stringify({event:'hello',connection_id:'2',max_message_bytes:8192,max_chat_codepoints:500,max_chat_bytes:2048}));
    });
    await tab(page,'房间调度').click();
    await page.getByRole('list',{name:'AI 名单'}).getByRole('checkbox').check();
    await page.getByRole('button',{name:'拉入当前房间'}).click();
    const report=page.locator('.dispatcher .result[role=status]');
    assert.equal(await report.innerText(),dictionaries['zh-Hans'].messages.reconnectedElsewhereLeaveFirst);
    await prefer(page,'en');
    assert.equal(await report.innerText(),dictionaries.en.messages.reconnectedElsewhereLeaveFirst);
});

test('AI language has its own settings row in the profile form and details',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{locale:'en',reducedMotion:'reduce',hasTouch:true});
    const page=await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    await page.locator('#add-ai').tap();
    const language=page.locator(picker);
    for (const [width,height] of [[1366,900],[320,640],[568,320]]) {
        await page.setViewportSize({width,height});
        await language.scrollIntoViewIfNeeded();
        const effort=await page.locator('.editor fieldset').boundingBox();
        const field=await page.locator('.editor .profile-language').boundingBox();
        const key=await page.locator('.editor input[type=password]').boundingBox();
        assert.ok(effort.y+effort.height<=field.y && field.y+field.height<=key.y);
        assert.equal(field.x,key.x);
        await language.tap();
        const menu=await page.getByRole('menu').boundingBox();
        assert.ok(menu.x>=8 && menu.x+menu.width<=width-8 && menu.y>=8 && menu.y+menu.height<=height-8);
        await page.getByRole('menuitemradio',{name:'JA'}).tap();
    }
    await page.locator('.editor input').first().fill('望月');
    await page.locator('.editor input[type=password]').fill('mock-key');
    await page.locator('.editor .accent-button').tap();
    await page.locator('.profile').tap();
    assert.equal(await page.locator('dd '+picker+' [lang=en]').textContent(),'JA');
    await language.tap();
    await page.getByRole('menuitemradio',{name:'EN'}).tap();
    await page.locator('.editor .ai-actions button').last().tap();
    await page.locator('.profile').tap();
    assert.equal(await page.locator('dd '+picker+' [lang=en]').textContent(),'JA');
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
