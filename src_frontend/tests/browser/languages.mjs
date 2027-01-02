import test from 'node:test';
import assert from 'node:assert/strict';
import { languages, languageNames, dictionaries } from '../../src/i18n/index.ts';
import { openReleaseBrowser } from '../release-browser.mjs';
import { mirrorRoom } from '../fixtures/mirror-room.mjs';
import { sampleCourt } from '../room-browser.mjs';
import { addProfile, tab } from '../hosted-room.mjs';

const globe='[data-language="ui"]', picker='[data-language="ai"]';
const settled=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
async function changeLanguage(page,value) {
    await page.evaluate(tag=>{
        Object.defineProperty(navigator,'languages',{value:['fr',tag],configurable:true});
        window.dispatchEvent(new Event('languagechange'));
    },value);
}
async function prefer(page,value) {
    await changeLanguage(page,value);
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

test('LANG replaces the current tool and allows one-click switches without reopening the old panel',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',hasTouch:true});
    const page=await context.newPage(), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const trigger=page.locator(globe), panel=page.locator('#tool-panel');
    const expanded=page.locator('#tool-rail .tool-item[aria-expanded=true]');
    const menu=page.getByRole('menu');
    const templates=panel.locator('.guide-nav a').last();
    await page.goto(origin+'/#/login?panel=guide&section=templates');
    assert.equal(await templates.getAttribute('aria-current'),'page');
    await trigger.click();
    await menu.waitFor();
    assert.equal(await panel.count(),0);
    assert.deepEqual(await expanded.evaluateAll(items=>items.map(el=>el.id)),['tool-language']);
    assert.equal(new URL(page.url()).hash,'#/login');
    await page.goBack();
    await panel.locator('.close:focus').waitFor();
    assert.equal(await templates.getAttribute('aria-current'),'page');
    assert.ok(await menu.isHidden());
    await page.goForward();
    await page.locator('#tool-handle:focus').waitFor();
    assert.equal(await panel.count(),0);
    assert.ok(await menu.isHidden());
    await page.locator('#tool-handle').click();
    await trigger.click();
    await page.locator('#tool-help').click();
    await panel.locator('.close:focus').waitFor();
    assert.ok(await menu.isHidden());
    assert.deepEqual(await expanded.evaluateAll(items=>items.map(el=>el.id)),['tool-help']);
    await trigger.focus();
    await page.keyboard.press('Enter');
    await menu.locator(':focus').waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    assert.equal(await expanded.count(),0);
    assert.equal(await panel.count(),0);
    await page.setViewportSize({width:320,height:240});
    await trigger.tap();
    await page.locator('#tool-guide').tap();
    await panel.locator('.guide-nav').waitFor();
    await trigger.tap();
    await trigger.tap();
    assert.equal(await expanded.count(),0);
    await page.setViewportSize({width:1280,height:800});
    await trigger.click();
    // The rail itself is exposed so that the other tools can be clicked in one step.
    const rail=await page.locator('#tool-rail').boundingBox();
    await page.mouse.click(rail.x+1,rail.y+rail.height/2);
    assert.ok(await menu.isHidden());
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    await trigger.click();
    const replay=await page.locator('.main-nav a').last().boundingBox();
    await page.mouse.click(replay.x+replay.width/2,replay.y+replay.height/2);
    assert.ok(await menu.isHidden());
    assert.equal(new URL(page.url()).hash,'#/login','dismissing the menu must not follow the link beneath it');
    await trigger.tap();
    await page.locator('.tool-fold').tap();
    await page.locator('#tool-handle:focus').waitFor();
    assert.ok(await menu.isHidden());
    assert.deepEqual(errors,[]);
});

test('dismissing LANG over an actionable seat consumes just the first tap',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',hasTouch:true});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'night'});
    const seat=page.locator('[data-target-seat="4"]');
    await page.locator('#tool-handle').tap();
    await page.locator(globe).tap();
    const box=await seat.boundingBox();
    const tap=()=>page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
    await tap();
    assert.ok(await page.getByRole('menu').isHidden());
    assert.equal(await seat.getAttribute('aria-pressed'),'false');
    await tap();
    assert.equal(await seat.getAttribute('aria-pressed'),'true');
});

test('UI and AI language choices use fixed abbreviations under every UI language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:360,height:740},hasTouch:true,isMobile:true});
    const page=await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    const codes=['CHS','CHT','EN','JA'];
    const options=page.getByRole('menuitemradio').locator('bdi');
    for (const [i,language] of languages.entries()) {
        await page.locator(globe).tap();
        assert.deepEqual(await options.allTextContents(),['AUTO',...codes]);
        await options.nth(i+1).tap();
        assert.equal(await page.locator('html').getAttribute('lang'),language);
        assert.equal(await page.locator('#tool-panel').count(),0);
        await page.locator('#tool-ai').tap();
        await page.locator('#add-ai').tap();
        await page.locator(picker).tap();
        assert.deepEqual(await options.allTextContents(),codes);
        await options.nth(i).tap();
        assert.equal(await page.locator(picker+' [lang=en]').textContent(),codes[i]);
        assert.equal(await page.locator('html').getAttribute('lang'),language);
    }
    await page.locator('.editor input').first().fill('未保存');
    await page.locator('.editor input[type=password]').fill('mock-draft');
    await page.locator(picker).tap();
    assert.deepEqual(await options.allTextContents(),codes);
    await page.locator(globe).tap();
    assert.equal(await page.locator(':popover-open').count(),1);
    assert.equal(await page.locator('#tool-panel').count(),0);
    assert.deepEqual(await options.allTextContents(),['AUTO',...codes]);
    await options.first().tap();
    assert.equal(await page.locator('html').getAttribute('lang'),'zh-Hans');
    await page.locator('#tool-ai').tap();
    await page.locator('#add-ai').tap();
    assert.equal(await page.locator('.editor input').first().inputValue(),'');
    assert.equal(await page.locator('.editor input[type=password]').inputValue(),'');
    assert.equal(await page.locator(picker+' [lang=en]').textContent(),'CHS');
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

async function mockLobby(page) {
    const requests=[];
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
    return {token,requests,disconnect:()=>connection.close(),reconnected:reconnected.promise};
}

test('the lobby wraps the full server address on a phone in every language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:320,height:640}});
    const page=await context.newPage();
    const endpoint='ws://werewolf-game-server.long-subdomain.example.test:28471/ws/game';
    await mockLobby(page);
    await page.addInitScript(url=>sessionStorage.setItem('lycan:server',url),endpoint);
    await page.goto(origin+'/#/lobby');
    await page.locator('input[autocomplete=nickname]').fill('Test');
    await page.locator('.game-form .submit').first().click();
    const address=page.locator('.lobby-heading .info-cells li').last();
    assert.equal(await address.innerText(),endpoint);
    for (const language of languages) {
        await prefer(page,language);
        assert.ok(await address.evaluate(cell=>{
            const range=document.createRange();
            range.selectNodeContents(cell);
            const lines=[...range.getClientRects()].filter(rect=>rect.width);
            const box=cell.getBoundingClientRect();
            return lines.length>1 && box.right<=innerWidth && lines.every(line=>line.left>=box.left && line.right<=box.right);
        }),language);
    }
});

test('canvas titles and their accents keep the master palette across lazy page loads',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const ink='rgb(239, 255, 255)';
    async function checkHeading(page,selector) {
        const heading=page.locator(selector+' h1');
        const colors=await heading.evaluate(el=>{
            const frame=el.closest('.section-title');
            return {
                heading:getComputedStyle(el).color,
                text:getComputedStyle(el.querySelector('.caption-frame > bdi')).color,
                shadow:getComputedStyle(el).textShadow,
                line:frame ? getComputedStyle(frame,'::before').backgroundColor : getComputedStyle(el).borderLeftColor,
                subtitle:frame ? getComputedStyle(frame.querySelector('small')).color : null,
                navigation:Array.from(document.querySelectorAll('.main-nav a'),a=>getComputedStyle(a).color),
            };
        });
        assert.deepEqual(colors,{heading:ink,text:ink,shadow:'rgba(19, 41, 52, 0.62) 0px 1px 4px',line:ink,
            subtitle:selector==='.table-heading' ? null : ink,navigation:[ink,ink,ink]},page.url());
    }
    const replay=await context.newPage();
    await replay.goto(origin+'/#/replay');
    await checkHeading(replay,'section.page-heading');
    const lobby=await context.newPage();
    await mockLobby(lobby);
    await lobby.goto(origin+'/#/lobby');
    await lobby.locator('input[autocomplete=nickname]').fill('Test');
    await lobby.locator('.game-form .submit').first().click();
    const table=await context.newPage();
    await mirrorRoom(table,origin,{scene:'waiting'});
    for (const [page,selector] of [[lobby,'.lobby-heading'],[table,'.table-heading']]) {
        await checkHeading(page,selector);
        await page.locator('.main-nav a').last().click();
        await checkHeading(page,'section.page-heading');
        await page.locator('.empty-state .primary').click();
        await checkHeading(page,selector);
        await page.setViewportSize({width:320,height:640});
        for(const language of languages) {
            await prefer(page,language);
            await checkHeading(page,selector);
        }
    }
});

test('registration, reconnect and logout work after switching languages with storage disabled',{timeout:20000},async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage(), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
        for (const key of ['localStorage','sessionStorage'])
            Object.defineProperty(window,key,{get(){throw new DOMException('Blocked','SecurityError');}});
    });
    const {token,requests,disconnect,reconnected}=await mockLobby(page);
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
    await disconnect();
    await reconnected;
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

test('AI dispatch status fits without nested scrolling or moving the row across languages',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'waiting'});
    await page.goto(origin+'/#/table?panel=ai');
    await addProfile(page,1,'deepseek','mock-key');
    await tab(page,'房间调度').click();
    const status=page.locator('.dispatcher .state[role=status]');
    await status.waitFor();
    await page.evaluate(()=>document.fonts.ready);
    async function check(expected) {
        for(const [width,height] of [[1366,900],[390,844],[320,640]]) {
            await page.setViewportSize({width,height});
            let baseline;
            for(const code of languages) {
                await prefer(page,code);
                const info=await status.evaluate(el=>{
                    const row=el.closest('li');
                    const boxes=[row,...row.querySelectorAll('input, strong, .state, small, button')].map(node=>{
                        const {x,y,width,height}=node.getBoundingClientRect();
                        return [x,y,width,height];
                    });
                    const label=el.querySelector('bdi:last-child');
                    const overflow=[el,...el.querySelectorAll('*')].filter(node=>node instanceof HTMLElement &&
                        (node.scrollWidth>node.clientWidth+1 || node.scrollHeight>node.clientHeight+1))
                        .map(node=>[node.tagName,node.clientWidth,node.clientHeight,node.scrollWidth,node.scrollHeight]);
                    return {boxes,overflow,text:el.textContent.trim(),font:getComputedStyle(label).fontSize};
                });
                const name=code+' '+width+' '+info.text;
                await checkGroup(page,'.dispatcher .effort .caption-frame > bdi',name);
                assert.equal(info.text,expected(dictionaries[code].messages),name);
                assert.deepEqual(info.overflow,[],name);
                assert.equal(info.font,'12px',name);
                baseline ??= info.boxes;
                assert.deepEqual(info.boxes,baseline,name);
            }
        }
        await prefer(page,'zh-Hans');
    }
    await check(m=>m.outside);
    const user_id=String(1n<<57n);
    let send;
    await page.routeWebSocket('**/ws/game',socket=>{
        send=m=>socket.send(JSON.stringify(m));
        socket.onMessage(raw=>{
            const {op,request_id}=JSON.parse(raw);
            if(op==='register')send({op,request_id,ok:true,user_id,token:'b'.repeat(64),room_id:'12'});
        });
        send({event:'hello',connection_id:'2',max_message_bytes:8192,max_chat_codepoints:500,max_chat_bytes:2048});
    });
    await page.getByRole('list',{name:'AI 名单'}).getByRole('checkbox').check();
    await page.getByRole('button',{name:'拉入当前房间'}).click();
    await page.locator('.dispatcher .row-toggle').waitFor();
    for(const ready of [false,true]) {
        const stamp={room_id:'12',game_id:null,version:ready?'2':'1',public_seq:'0',remaining_ms:null};
        send({...stamp,event:'room_snapshot',members:[{user_id,seat:10,ready,name:'AI-1'}],running:false,configuration:{}});
        send({...stamp,event:'private_snapshot',user_id,seat:10,private_seq:'0',private_stream_id:'6',actions:[],chat:{}});
        await status.filter({hasText:ready?'已准备':'未准备'}).waitFor();
        await check(m=>m.seatLabel.replace('{seat}','10')+' '+(ready?m.playerReady:m.notReady));
    }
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
    const preview=page.locator('.profile-detail dd[lang=en]');
    assert.equal(await language.count(),0);
    assert.equal(await preview.innerText(),'JA');
    await page.locator(globe).tap();
    await page.getByRole('menuitemradio',{name:'CHT'}).tap();
    await page.locator('#tool-ai').tap();
    await page.locator('.profile').tap();
    assert.equal(await preview.innerText(),'JA');
    await page.getByRole('button',{name:dictionaries['zh-Hant'].messages.edit,exact:true}).tap();
    await language.tap();
    await page.getByRole('menuitemradio',{name:'EN'}).tap();
    await page.locator('.editor .ai-actions button').last().tap();
    await page.locator('.profile').tap();
    assert.equal(await preview.innerText(),'JA');
    assert.equal(await language.count(),0);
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
    await compareLabels(page,'profile validation',320,640,['.editor .ai-actions .caption-frame > bdi']);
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
    const preview=page.locator('.profile-detail dd[lang=en]');
    assert.equal(await preview.innerText(),'EN');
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
    await page.getByRole('button',{name:dictionaries.ja.messages.edit,exact:true}).click();
    await profile.click();
    await choices.nth(1).click();
    await page.locator('.editor .ai-actions button').last().click();
    await page.locator('.profile').click();
    assert.equal(await preview.innerText(),'EN');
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

async function checkGroup(page,selector,description) {
    const labels=await page.locator(selector).evaluateAll(nodes=>nodes.filter(el=>el.clientWidth).map(el=>{
        const {fontSize,overflowY}=getComputedStyle(el);
        return {text:el.textContent,fontSize,overflowY,dx:el.scrollWidth-el.clientWidth,dy:el.scrollHeight-el.clientHeight};
    }));
    const context=description+' '+selector;
    assert.ok(labels.length,context);
    assert.deepEqual(labels.filter(el=>el.dx>1 || el.dy>1 || ['auto','scroll'].includes(el.overflowY)),[],context);
    assert.equal(new Set(labels.map(el=>el.fontSize)).size,1,context);
}

async function compareLabels(page,scene,width,height,groups=[]) {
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
        for (const selector of groups) await checkGroup(page,selector,scene+' '+width+' '+code);
    }
}

test('judge captions and actual lines stay centered together across languages and table layouts',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage(),now=Date.now();
    await page.clock.install({time:now-10000});
    const room=await mirrorRoom(page,origin,{scene:'day',count:16});
    await page.clock.pauseAt(now);
    const table=page.locator('.live-table');
    for (const event of [
        {event:'window_opened',window_id:'3',phase:'day_speech',speaker:0,day:1,night:1},
        {event:'vote_result',window_id:'4',kind:'exile',round:0,result:'pk',seats:Array.from({length:16},(_,i)=>i)},
        {event:'knowledge',window_id:'2',day:0,night:1,target:15,faction:1},
    ]) {
        const personal=event.event==='knowledge';
        const banner=page.locator(personal ? '.personal-notice .bulletin[data-stream=private]' : '.members .bulletin[data-stream=public]');
        room.announce(event);
        await banner.waitFor();
        let wrapped=false;
        for (const [width,height,limit] of [[1366,900],[1366,900,900],[1366,900,899.625],[390,844],[320,568],[568,320],[844,390]]) {
            await page.setViewportSize({width,height});
            await table.evaluate((el,w)=>el.style.width=w ? w+'px' : '',limit);
            await page.locator('.drawer-tools').waitFor({state:(limit??width)<900 ? 'visible' : 'detached'});
            let baseline;
            for (const code of languages) {
                await changeLanguage(page,code);
                // The frozen playback clock does not flush native ResizeObserver callbacks.
                await banner.evaluate(el=>new Promise(done=>{
                    const observer=new ResizeObserver(()=>{ observer.disconnect(); done(); });
                    observer.observe(el);
                }));
                const result=await banner.evaluate(el=>{
                    const rect=el.getBoundingClientRect(),icon=el.querySelector('.caption svg').getBoundingClientRect();
                    const body=el.querySelector('strong'),range=document.createRange();
                    range.selectNodeContents(body);
                    const lines=[...range.getClientRects()];
                    const clear=[...document.querySelectorAll('.turn-slot,.phase-copy time')].every(node=>{
                        const box=node.getBoundingClientRect();
                        return box.top>=rect.bottom-1 || box.bottom<=rect.top+1 || box.right<=rect.left || box.left>=rect.right;
                    });
                    return {
                        box:[rect.x,rect.y,rect.width,rect.height],text:body.innerText,clear,lines:lines.length,
                        caption:el.querySelector('.caption').innerText.trim(),through:getComputedStyle(el).pointerEvents==='none',
                        above:icon.top-rect.top,below:rect.bottom-lines.at(-1).bottom,
                        stacked:icon.bottom<=body.getBoundingClientRect().top+1 && lines.every(line=>Math.abs(line.left-icon.left)<1),
                        fits:body.scrollHeight<=body.clientHeight+1 && body.scrollWidth<=body.clientWidth+1,
                    };
                });
                const label=JSON.stringify({width,height,limit,code,result});
                baseline??=result.box;
                assert.deepEqual(result.box,baseline,label);
                const {messages}=dictionaries[code];
                assert.equal(result.caption,personal ? messages.privateOnlyYou : messages.judgeBulletin,label);
                if (event.event==='window_opened') assert.ok(result.text.startsWith(messages.dayTalk),label);
                if (event.event==='vote_result') assert.ok(result.text.startsWith(messages.tiebreak) && result.text.includes(event.seats.join(' ')),label);
                if (personal) assert.ok(result.text.includes(messages.village),label);
                wrapped ||= result.lines>1;
                assert.ok(result.fits && result.clear && result.stacked && result.through,label);
                assert.ok(result.below>=0 && Math.abs(result.above-result.below)<=4,label);
            }
        }
        if (event.event==='vote_result') assert.ok(wrapped,'a full tiebreak exercises multiline announcements');
        await page.clock.fastForward(2000);
        await banner.waitFor({state:'detached'});
    }
});

test('role counts and guide rows stay aligned across languages with native scrollbars',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await context.newPage();
    const roles=Object.keys(dictionaries.en.roleText);
    await mirrorRoom(page,origin,{scene:'waiting',catalog:{roles,presets:['six_player_open']}});
    await page.getByRole('button',{name:'配牌与房规'}).click();
    await page.locator('.configuration summary').click();
    await page.locator('.role-counts input').last().waitFor();
    assert.equal(await page.locator('.role-counts input').count(),roles.length);
    for(const width of [1366,641,390,320]) {
        await compareLabels(page,'role counts',width,740,['.role-counts .caption-frame > bdi']);
    }
    await page.keyboard.press('Escape');
    await page.goto(origin+'/#/table?panel=guide');
    await page.locator('.role-card').first().waitFor();
    for(const width of [1366,390,320]) {
        await compareLabels(page,'role briefs',width,740,['.role-card small .caption-frame > bdi']);
    }
});

test('room rules fit at one font size in the editor and deck across languages',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await context.newPage();
    await mirrorRoom(page,origin,{scene:'waiting'});
    for(const [name,count,...groups] of [
        ['配牌与房规',10,'.configuration :is(.rule,footer button) .caption-frame > bdi','.preset .caption-frame > bdi'],
        ['配牌',18,'.deck-rules .caption-frame > bdi'],
    ]) {
        await page.getByRole('button',{name,exact:true}).click();
        const labels=page.locator(groups[0]);
        await labels.first().waitFor();
        assert.equal(await labels.count(),count);
        for(const [width,height] of [[1366,900],[641,520],[521,420],[461,520],[390,844],[320,568]]) {
            await compareLabels(page,name,width,height,groups);
        }
        await page.keyboard.press('Escape');
        await labels.first().waitFor({state:'detached'});
    }
});

test('preset rule cells form complete rows with stable dividers in every language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await context.newPage();
    await page.goto(origin+'/#/login?panel=guide&section=templates');
    for (const [preset,count] of [['six_player_open',5],['standard',6],['ten_miracle_merchant',6],['cursed_fox_crow',7],['cloud_investigation',7],['salon_night',7]]) {
        await page.locator('[data-template="'+preset+'"] button').click();
        const rules=page.locator('.catalog-detail .info-cells');
        await rules.waitFor();
        for (const width of [1280,390,320]) {
            await page.setViewportSize({width,height:width===320 ? 480 : 820});
            let baseline;
            for (const code of languages) {
                await prefer(page,code);
                const label=[preset,width,code].join(' ');
                const cells=await rules.evaluate(list=>{
                    const box=list.getBoundingClientRect();
                    return [...list.children].map(cell=>{
                        const {left,right,top,bottom}=cell.getBoundingClientRect();
                        return {left,right,top,bottom,start:box.left,end:box.right,divider:getComputedStyle(cell).boxShadow};
                    });
                });
                assert.equal(cells.length,count,label);
                baseline??=cells;
                assert.deepEqual(cells,baseline,label);
                const rows=Map.groupBy(cells,cell=>cell.top);
                assert.equal(rows.size,width===1280 ? count===5 ? 1 : 2 : Math.ceil(count/2),label);
                let previous;
                for (const row of rows.values()) {
                    assert.equal(row[0].left,row[0].start,label);
                    assert.equal(row.at(-1).right,row[0].end,label);
                    if (previous) assert.equal(row[0].top,previous.bottom,label);
                    for (const [i,cell] of row.entries()) {
                        assert.notEqual(cell.divider,'none',label);
                        if (i) assert.equal(row[i-1].right,cell.left,label);
                    }
                    previous=row[0];
                }
                await checkGroup(page,'.catalog-detail .info-cells .caption-frame > bdi',label);
            }
        }
        await page.keyboard.press('Escape');
        await rules.waitFor({state:'detached'});
    }
});

test('catalog headings use all available space and keep their type size with native scrollbars',async t=>{
    // A persistent scrollbar takes space away from the title column on desktop Edge.
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await context.newPage();
    for(const [panel,entry] of [
        ['help','.catalog-row:nth-child(2)'],
        ['guide&section=templates','[data-template="ten_knight_white_wolf_king"]'],
        ['guide','[data-role="awakened_hidden_wolf"]'],
    ]) {
        await page.goto(origin+'/#/login?panel='+panel);
        const button=page.locator(entry+' h3 button');
        await button.waitFor();
        for (const [width,height] of [[320,640],[390,844],[1366,900]]) {
            const groups=['.tool-item span','#panel-title .caption-frame > bdi','.catalog-row h3 .caption-frame > bdi'];
            if(panel.includes('templates')) groups.push('.player-count');
            await compareLabels(page,panel,width,height,groups);
            if (panel!=='help') {
                const bounds=await page.locator('.archive').evaluate(panel=>{
                    const rect=selector=>panel.querySelector(selector).getBoundingClientRect();
                    const first=rect('.catalog-row'), second=rect('.catalog-row + .catalog-row');
                    const body=panel.querySelector('.panel-body');
                    const row=getComputedStyle(panel.querySelector('.catalog-row'));
                    return {
                        left:first.left-rect('.guide-nav a:first-child').left,
                        right:first.right-rect('.guide-nav a:last-child').right,
                        gap:second.top-first.bottom, unused:body.clientWidth-first.width,
                        image:row.backgroundImage, color:row.backgroundColor,
                    };
                });
                assert.deepEqual(bounds,{left:0,right:0,gap:0,unused:0,image:'none',color:'rgba(0, 0, 0, 0)'},panel+' '+width);
            }
            await button.click();
            const dialog=page.locator('.catalog-detail');
            await dialog.waitFor();
            // The role gallery has a free-flowing reading pane, independent of its fixed header.
            if (panel==='guide') {
                assert.equal(await dialog.locator('.strip').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
                const close=await dialog.locator('.close').boundingBox();
                for (const code of [...languages,languages[0]]) {
                    await prefer(page,code);
                    await checkGroup(page,'.gallery header .caption-frame > bdi',code+' '+width);
                    assert.equal(await dialog.locator('.brief').innerText(),dictionaries[code].roleText.awakened_hidden_wolf.brief);
                    assert.deepEqual(await dialog.locator('.close').boundingBox(),close);
                }
            } else {
                await compareLabels(page,panel+' detail',width,height,['.detail-head h2 .caption-frame > bdi']);
            }
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'detached'});
        }
    }
});

test('the active scrollbar changes contrast without resizing its list or recoloring the page',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await context.newPage();
    await page.goto(origin+'/#/login?panel=guide');
    const list=page.locator('.panel-body');
    const first=page.locator('.role-card button').first();
    await first.waitFor();
    await page.mouse.move(0,0);
    const measure=()=>list.evaluate(el=>({
        color:getComputedStyle(el).scrollbarColor, width:el.clientWidth,
        page:getComputedStyle(document.documentElement).scrollbarColor,
    }));
    const rest=await measure();
    assert.notEqual(rest.color,'auto');
    assert.notEqual(rest.page,rest.color);
    assert.equal(await page.locator('.tool-rail').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
    await list.hover();
    const active=await measure();
    assert.notEqual(active.color,rest.color);
    assert.deepEqual(active,{...rest,color:active.color});
    await page.mouse.move(0,0);
    await first.focus();
    assert.deepEqual(await measure(),active);
    await page.locator('.panel-head .close').focus();
    await list.evaluate(el=>el.scrollBy(0,100));
    await page.waitForFunction(color=>getComputedStyle(document.querySelector('.panel-body')).scrollbarColor===color,active.color);
    assert.deepEqual(await measure(),active);
    await page.waitForFunction(color=>getComputedStyle(document.querySelector('.panel-body')).scrollbarColor===color,rest.color);
    assert.deepEqual(await measure(),rest);
    await page.emulateMedia({forcedColors:'active'});
    assert.equal((await measure()).color,'auto');
});

test('room, watcher and seat menus share edge-to-edge actions in every language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    for (const scene of ['waiting','night']) {
        const page=await context.newPage();
        await page.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>1000}));
        const running=scene==='night';
        await mirrorRoom(page,origin,{scene,watchers:3,onKick:running ? ()=>{} : undefined,
            roomOperations:['leave_room',running ? 'force_abort' : 'close_room']});
        const menu=page.locator('.table-menu:popover-open');
        const actions=menu.locator(':scope > button,.menu-actions > button');
        for(const [width,height] of [[320,640],[320,240],[568,320],[1366,900]]) {
            await page.setViewportSize({width,height});
            await page.evaluate(settled);
            for(const [name,trigger] of [
                ['room',page.locator('.icon-button[popovertarget="room-operations"]')],
                ['seat',page.locator('.seat-wrap .member-more').nth(1)],
                ['watcher',page.locator('.watcher .member-more').first()],
            ]) {
                if(name==='watcher') await page.locator('.spectators').click();
                await trigger.press('Enter');
                await menu.waitFor();
                const label=[scene,name,width,height].join(' ');
                const marks=running && name==='seat';
                const groups=['.table-menu:popover-open > button .caption-frame > bdi, .table-menu:popover-open .menu-actions .caption-frame > bdi'];
                if (marks) groups.push('.mark-menu:popover-open .stamp .caption-frame > bdi');
                if (name==='watcher') groups.push('.watcher .seat-head > b .caption-frame > bdi');
                await compareLabels(page,label,width,height,groups);
                const box=await menu.boundingBox();
                assert.ok(box.x>=0 && box.y>=0 && box.x+box.width<=width && box.y+box.height<=height,label+' '+JSON.stringify(box));
                const rows=await actions.evaluateAll(buttons=>buttons.map(button=>{
                    const rect=button.getBoundingClientRect(), style=getComputedStyle(button);
                    return {left:rect.left,right:rect.right,height:rect.height,background:style.backgroundImage,align:style.textAlign};
                }));
                assert.equal(rows.length,name==='room' || marks ? 2 : 1,label);
                assert.equal(rows[0].left,box.x+1,label);
                assert.equal(rows.at(-1).right,box.x+box.width-1,label);
                assert.ok(rows.every(row=>row.height>=44 && row.background==='none' && row.align==='start'),label);
                if (marks) assert.equal(rows[0].right,rows[1].left,label);
                if (name!=='room') assert.equal(await actions.last().isEnabled(),running,label);
                await page.keyboard.press('Escape');
                await menu.waitFor({state:'hidden'});
                assert.ok(await trigger.evaluate(el=>el===document.activeElement),label);
                if(name==='watcher') await page.keyboard.press('Escape');
            }
        }
        await page.close();
    }
});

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

test('mirror countdown keeps the clock and phase still across minute and urgency changes',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    await page.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>window.elapsed ?? 0}));
    await mirrorRoom(page,origin,{scene:'day',turn:{phase:'exile_vote',actions:[]},remainingMs:601000});
    for(const [width,height] of [[1440,900],[320,640],[568,320]]) {
        await page.setViewportSize({width,height});
        await page.evaluate(settled);
        let baseline;
        for(const seconds of [601,600,599,71,60,58,51,16,15,11,0]) {
            const reading=await page.evaluate(async seconds=>{
                window.elapsed=(601-seconds)*1000;
                document.dispatchEvent(new Event('visibilitychange'));
                await new Promise(requestAnimationFrame);
                const timer=document.querySelector('.phase-copy time');
                const boxes=[timer,timer.querySelector('svg'),document.querySelector('.phase-copy h2')].map(el=>{
                    const {x,y,width,height}=el.getBoundingClientRect();
                    return [x,y,width,height];
                });
                return {text:timer.textContent,boxes,urgent:timer.classList.contains('urgent')};
            },seconds);
            assert.equal(reading.text,Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'));
            assert.equal(reading.urgent,seconds<=15);
            baseline ??= reading.boxes;
            assert.deepEqual(reading.boxes,baseline,width+' '+reading.text);
        }
    }
});

test('skill tabs and hand buttons keep complete names and stable positions across languages',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'},{ignoreDefaultArgs:['--hide-scrollbars']});
    for(const [role,night_step,ids] of [
        ['witch','witch',['antidote','poison']],
        ['awakened_wolf_beauty','wolves',['wolf_attack','self_destruct','awakened_charm']],
    ]) {
        const page=await context.newPage();
        await page.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>0}));
        const skills=ids.map((skill,i)=>({skill,skill_instance_id:String(i+1),remaining:1,source:{origin:'role'}}));
        const actions=skills.map(skill=>({...skill,action:'use_skill',min_targets:1,max_targets:1,candidates:[1,2,3]}));
        await mirrorRoom(page,origin,{scene:'night',turn:{phase:'night_actions',night_step,hand:{role,skills},actions:[...actions,{action:'pass'}]}});
        const tabs=page.getByRole('tablist').getByRole('tab');
        const hand=page.locator('.personal-column');
        for(const [width,height] of [[1440,900],[1024,768],[320,640],[568,320]]) {
            await page.setViewportSize({width,height});
            await page.evaluate(settled);
            const compact=await page.locator('.drawer-tools').isVisible();
            if(compact) await page.locator('.drawer-tools button').first().click();
            await hand.locator('button.ability').first().waitFor();
            let baseline;
            for(const code of languages) {
                await prefer(page,code);
                const name=role+' '+width+' '+code;
                const labels=ids.map(id=>dictionaries[code].skillText[id].name);
                assert.deepEqual(await page.locator('.turn-tabs button').allTextContents(),labels,name);
                assert.deepEqual(await hand.locator('.ability .caption-frame').allTextContents(),labels,name);
                for(const group of ['.turn-tabs button','.ability[data-ability]','.identity-copy h3','.phase-copy > span','.seat-wrap .face']) {
                    await checkGroup(page,group+' .caption-frame > bdi',name);
                }
                assert.ok(await hand.evaluate(el=>el.scrollWidth<=el.clientWidth),name);
                const geometry=await page.locator('.turn-card button, .personal-tools button, .phase-copy time').evaluateAll(buttons=>
                    buttons.map(el=>el.getBoundingClientRect().toJSON()));
                baseline ??= geometry;
                assert.deepEqual(geometry,baseline,name);
            }
            if(compact) await page.keyboard.press('Escape');
            await prefer(page,'zh-CN');
        }
        await tabs.last().click();
        assert.equal(await page.locator('.turn-card').getAttribute('data-skill'),ids.at(-1));
        await page.close();
    }
});

test('short seat states, revealed roles and result labels fit in every language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    await page.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>0}));
    const room=await mirrorRoom(page,origin,{scene:'day',turn:{phase:'day_speech',hand:{role:'witch'},actions:[{action:'end_speech'}]}});
    for(const width of [1440,390,320]) {
        await compareLabels(page,'seats',width,800,['.seat-wrap .status .caption-frame > bdi','.seat-wrap .face .caption-frame > bdi']);
    }
    room.settle();
    await page.locator('.result-sheet[open]').waitFor();
    // The timed announcement can disappear between the baseline and a language change.
    await page.locator('.bulletin[data-motion=end]').waitFor({state:'detached'});
    for(const width of [1440,390,320]) {
        await compareLabels(page,'results',width,800,['.role-line .caption-frame > bdi','.verdict .info-cells .caption-frame > bdi']);
    }
});

test('the private log localizes saved pursuit choices and deadline defaults',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    const base={kind:'decision_choice',day:1,night:1,phase:'duel_pursuit'};
    const knowledge=[
        {...base,window_id:'1',decision_id:'10',choice:'accept',targets:[3]},
        {...base,window_id:'2',decision_id:'11',choice:'timeout',targets:[]},
    ];
    await mirrorRoom(page,origin,{scene:'day',turn:{phase:'day_speech',actions:[],hand:{role:'awakened_knight',knowledge}}});
    const records=page.locator('.table-fold .fold-body ol li');
    await records.first().waitFor({state:'attached'});
    for(const code of languages) {
        await prefer(page,code);
        const {messages}=dictionaries[code];
        const [pursuit,timeout]=await records.allTextContents();
        assert.ok(pursuit.includes(messages.duelPursuit) && pursuit.includes(messages.continueDuel) && pursuit.includes('3'),pursuit);
        assert.ok(timeout.includes(messages.sheathe) && !timeout.includes('{') && !timeout.includes('3'),timeout);
    }
});

test('election, voting and skill controls keep their hit areas and legible choices in every language',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:1366,height:900}});
    const skill={action:'use_skill',source:{origin:'role'},min_targets:1,max_targets:1,candidates:[1,2,3]};
    const turns=[
        {phase:'sheriff_signup',actions:[{action:'sheriff_candidacy',standing:[true,false]}]},
        {phase:'sheriff_speech',actions:[{action:'end_speech'},{action:'sheriff_candidacy',standing:[false]}]},
        {phase:'exile_vote',actions:[{action:'vote',candidates:[1,2,3,null]}]},
        {phase:'collaboration',actions:[{action:'decision',decision_id:'18',target:2,helpers:[0,3],choices:['accept','reject']}]},
        {phase:'speech_order',actions:[{action:'decision',decision_id:'19',choices:['clockwise','counterclockwise']}]},
        {phase:'duel_pursuit',actions:[{action:'decision',decision_id:'20',choices:['reject','accept'],
            candidates:[1,2],min_targets:1,max_targets:1}],accept:'continueDuel',reject:'sheathe'},
        {phase:'duel_pursuit',actions:[{action:'decision',decision_id:'23',choices:['reject'],
            candidates:[],min_targets:0,max_targets:0}],accept:'continueDuel',reject:'sheathe'},
        {phase:'induced_explosion',actions:[{action:'decision',decision_id:'21',choices:['reject','accept'],
            candidates:[1,2],min_targets:1,max_targets:1}],accept:'detonate',reject:'reject'},
        {phase:'dream_execution',actions:[{action:'decision',decision_id:'22',choices:['reject','accept'],
            candidates:[],min_targets:0,max_targets:0}],accept:'executeDream',reject:'spareDream',
            hand:{knowledge:[{kind:'dream_activity',window_id:'3',target:0,acted:false}]}},
        {phase:'night_actions',actions:[
            {...skill,skill:'inspect_alignment',skill_instance_id:'1'},
            {...skill,skill:'poison',skill_instance_id:'2'},
            {action:'pass'},
        ]},
    ];
    for(const turn of turns) {
        const page=await context.newPage();
        await mirrorRoom(page,origin,{scene:['night_actions','dream_execution'].includes(turn.phase) ? 'night' : 'day',turn});
        if(turn.phase==='sheriff_speech') await page.getByRole('tab',{name:'退水'}).click();
        await page.locator('.turn-card').waitFor();
        await page.evaluate(()=>document.fonts.ready);
        const buttons=page.locator('.turn-card button, .personal-tools .ability');
        for(const [width,height] of [[1366,900],[320,640],[568,320]]) {
            await page.setViewportSize({width,height});
            await page.evaluate(settled);
            let baseline;
            for(const code of [...languages,'zh-Hans']) {
                await prefer(page,code);
                const geometry=await buttons.evaluateAll(nodes=>nodes.map(el=>{
                    const {x,y,width,height}=el.getBoundingClientRect();
                    return [x,y,width,height];
                }));
                const description=turn.phase+' '+width+' '+code;
                baseline ??= geometry;
                assert.deepEqual(geometry,baseline,description);
                await checkGroup(page,'.turn-controls .caption-frame > bdi',description);
                const clipped=await buttons.locator('.caption-frame > bdi').evaluateAll(labels=>labels.filter(el=>
                    el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.textContent));
                assert.deepEqual(clipped,[],description);
                const messages=dictionaries[code].messages;
                if(turn.phase==='speech_order') {
                    const choices=page.locator('.chips button');
                    assert.deepEqual(await choices.evaluateAll(nodes=>nodes.map(el=>el.getAttribute('aria-label'))),
                        [messages.clockwiseChoice,messages.counterclockwise]);
                    assert.equal(await choices.first().evaluate(el=>el.offsetTop===el.nextElementSibling.offsetTop),true,description);
                }
                if(turn.phase==='sheriff_speech') assert.equal(await page.locator('[data-accept]').innerText(),messages.withdraw);
                if(turn.phase==='collaboration') assert.equal(await page.locator('[data-skip]').getAttribute('aria-label'),messages.declineInvite);
                if(turn.accept) {
                    assert.equal(await page.locator('[data-accept]').getAttribute('aria-label'),messages[turn.accept]);
                    assert.equal(await page.locator('[data-skip]').getAttribute('aria-label'),messages[turn.reject]);
                    assert.equal(await page.locator('[data-accept]').isEnabled(),turn.phase==='dream_execution');
                    assert.ok(await page.locator('[data-skip]').isEnabled());
                    if(turn.phase==='duel_pursuit') assert.equal((await page.locator('.turn-card').innerText()).includes(
                        messages.duelChoice),turn.actions[0].choices.includes('accept'),description);
                    if(turn.phase==='dream_execution') assert.ok((await page.locator('.turn-card').innerText()).includes(
                        messages.dreamIdle.replace('{when}','').replace('{target}',messages.seatNumber.replace('{seat}','0'))));
                }
                if(turn.phase==='exile_vote') assert.equal(await page.locator('[data-skip]').innerText(),messages.abstain);
            }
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
    await compareLabels(page,'avatars',390,844,['.avatar-dialog .option .caption-frame > bdi']);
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
