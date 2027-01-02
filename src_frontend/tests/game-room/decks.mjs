import assert from 'node:assert/strict';
import test from 'node:test';
import { roles, skills } from '../../src/data/catalog.ts';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameServer } from '../game-server.mjs';
import { openReleaseBrowser } from '../release-browser.mjs';
import { button, configure, createTable, enter, forwardSocket, player, seatAndReady, toggleCardLock } from '../room-browser.mjs';

test('admin card locks follow the clicked copy, survive reconnect and expire on apply or settlement', {timeout:120000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'配牌房主');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    const room = await host.locator('.live-table').getAttribute('data-room');
    const admin = await player(context,origin,server.url,'锁牌管理员',{admin:true});
    await enter(admin,room);
    const deck = page => button(page,'配牌');
    const publicDeck = admin.getByRole('dialog',{name:'配牌',exact:true});
    const panel = admin.getByRole('dialog',{name:'配牌与房规',exact:true});
    const wolf1 = button(publicDeck,'狼人 第1张'), wolf2 = button(publicDeck,'狼人 第2张');
    const seer = button(publicDeck,'预言家 第1张');
    const marked = publicDeck.locator('.card-lock');
    await deck(admin).click();
    await toggleCardLock(admin,'狼人',1);
    assert.equal(await wolf1.locator('.card-lock svg').count(),1);

    const wolfDetail = admin.getByRole('dialog',{name:'狼人',exact:true});
    const nextCard = await wolf2.elementHandle();
    await wolf1.click();
    // Focus may already have moved by the time the native close event arrives.
    await wolfDetail.evaluate(async (dialog, nextCard) => {
        const closed = new Promise(resolve => dialog.addEventListener('close',resolve,{once:true}));
        dialog.close();
        nextCard.focus();
        await closed;
    },nextCard);
    assert.ok(await wolf2.evaluate(el => el === document.activeElement));
    await wolf2.press('Space');
    const lock = button(wolfDetail,'已锁定');
    assert.equal(await lock.getAttribute('aria-pressed'),'false');
    assert.equal(await lock.innerText(),'');
    const icon = lock.locator('svg');
    assert.ok(await icon.isVisible());
    const unlocked = await icon.innerHTML();
    const target = await lock.boundingBox();
    assert.ok(target.width >= 44 && target.height >= 44);
    await lock.press('Enter');
    assert.equal(await lock.getAttribute('aria-pressed'),'true');
    assert.equal(await lock.innerText(),'');
    assert.notEqual(await icon.innerHTML(),unlocked);
    await admin.keyboard.press('Escape');
    await wolfDetail.waitFor({state:'detached'});
    assert.equal(await wolf1.locator('.card-lock').count(),0);
    assert.equal(await wolf2.locator('.card-lock').count(),1);
    await button(admin,'关闭配牌').click();

    // Reopening the deck and browsing another role preserves the locked copy.
    await deck(admin).click();
    await seer.click();
    await button(admin,'关闭角色详情').click();
    assert.equal(await wolf2.locator('.card-lock').count(),1);
    await toggleCardLock(admin,'狼人',2);
    assert.equal(await marked.count(),0);
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    await button(admin,'配牌与房规').click();
    const select = panel.getByLabel('板型',{exact:true});
    await select.selectOption('standard');
    await panel.getByText(/^已配 12 张/).waitFor();
    await button(admin,'关闭配置').click();
    await deck(admin).click();
    assert.equal(await seer.locator('.card-lock').count(),1);
    await admin.reload();
    await deck(admin).click();
    assert.equal(await seer.locator('.card-lock').count(),1);
    await deck(host).click();
    await button(host,'预言家 第1张').click();
    assert.equal(await button(host,'已锁定').count(),0);
    await button(host,'关闭角色详情').click();
    await button(host,'关闭配牌').click();
    await button(host,'配牌与房规').click();
    await button(host,'应用配牌与房规').click();
    await marked.waitFor({state:'detached'});
    await toggleCardLock(admin,'预言家');
    await admin.goto('about:blank');
    await button(host,'应用配牌与房规').click();
    await button(host,'关闭配置').click();
    await admin.goto(origin);
    await deck(admin).click();
    assert.equal(await marked.count(),0,'replaying the last reset must invalidate a selection made before disconnect');
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    const others = await Promise.all(Array.from({length:5},(_,i)=>player(context,origin,server.url,'锁牌席'+i)));
    await Promise.all(others.map(p=>enter(p,room)));
    await seatAndReady([...others,admin],6);
    await button(admin,'开始发牌').click();
    await admin.locator('[data-hand="seer"]').waitFor();
    assert.deepEqual((await Promise.all([...others,admin].map(p=>p.locator('[data-hand]').getAttribute('data-hand')))).sort(),
        ['hunter','seer','villager','villager','werewolf','werewolf']);
    await button(host,'房间管理').click();
    assert.equal(await button(host,'关闭房间').count(),0);
    await button(admin,'房间管理').click();
    await button(admin,'中止本局').click(); await admin.locator('[data-confirm]').click();
    await admin.locator('.live-table[data-running="false"]').waitFor();
    await deck(admin).click();
    assert.equal(await marked.count(),0);
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    await seatAndReady([...others,admin],6);
    await button(admin,'开始发牌').click();
    await admin.locator('[data-hand="seer"]').waitFor();
    const wolves = [];
    for (const peer of others) {
        if (await peer.locator('[data-hand]').getAttribute('data-hand') === 'werewolf') wolves.push(peer);
    }
    assert.equal(wolves.length,2);
    for (const wolf of wolves) {
        await button(wolf,'房间管理').click();
        await button(wolf,'离开房间').click(); await wolf.locator('[data-confirm]').click();
    }
    await admin.locator('[data-outcome="victory"]').waitFor();
    await deck(admin).click();
    assert.equal(await marked.count(),0);
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    await button(admin,'房间管理').click();
    await button(admin,'离开房间').click();
    await button(admin,'创建房间').click();
    await deck(admin).click();
    assert.equal(await marked.count(),0);
});

test('public deck shows every card and the active rules to players and spectators', {timeout:120000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'配牌房主',{admin:true});
    await button(host,'创建房间').click();
    const room = await host.locator('.live-table').getAttribute('data-room');
    const mobile = await openReleaseBrowser(t,{hasTouch:true,viewport:{width:320,height:568}});
    const [guest,spectator] = await Promise.all([
        player(context,origin,server.url,'入座玩家'),
        player(mobile.context,mobile.origin,server.url,'看牌观众'),
    ]);
    // Distinguish the frozen match deck from the editable room configuration in the spectator's feed.
    let waitingConfiguration;
    await forwardSocket(spectator,server.url,server.url,undefined,(message,route) => {
        if (message.event !== 'room_snapshot') return;
        if (message.current_game) {
            message.configuration = waitingConfiguration;
            route.send(JSON.stringify(message));
            return false;
        }
        if (message.preset_key === 'standard') waitingConfiguration = message.configuration;
    });
    await spectator.reload();
    await Promise.all([enter(guest,room),enter(spectator,room)]);
    await guest.locator('[data-sit="1"]').click();
    const dialog = page => page.getByRole('dialog',{name:'配牌',exact:true});
    const cards = page => dialog(page).getByRole('list',{name:'角色牌'}).getByRole('listitem');
    const rules = page => dialog(page).getByRole('list',{name:'本局房规'}).getByRole('listitem');
    const standardRules = ['胜利条件 屠边','警长 开启','自爆吞警徽 固定双爆','出局亮牌 关闭','公开票型 开启',
        '首夜狼刀 开启','首夜魅惑 开启','女巫自救 禁止','同守同救 出局'];
    const previews = new URL('../../build/test-results/',import.meta.url);
    await mkdir(previews,{recursive:true});

    for (const page of [host,guest,spectator]) {
        const trigger = button(page,'配牌');
        if (page === spectator) await trigger.tap();
        else await trigger.press('Enter');
        await dialog(page).getByText('标准场 12 张',{exact:true}).waitFor();
        const names = (await cards(page).allTextContents()).map(name=>name.trim());
        assert.deepEqual(names,['平民','平民','平民','平民','狼人','狼人','狼人','狼人','预言家','女巫','猎人','愚者']);
        await cards(page).filter({hasText:'狼人'}).first().locator('img').evaluate(img=>img.decode());
        const fool = cards(page).filter({hasText:'愚者'}).locator('.role-art img');
        await fool.evaluate(img=>img.decode());
        assert.match(await fool.getAttribute('src'), /\/fool[-.]/);
        assert.ok(await fool.isVisible());
        assert.deepEqual(await rules(page).allTextContents(), standardRules);
        const cells=await rules(page).evaluateAll(items=>items.map(el=>el.getBoundingClientRect().toJSON()));
        assert.ok(cells.every((cell,i)=>i<3 || cell.top>cells[i-3].bottom), 'Rule rows have independent borders');
        assert.ok(cells.every((cell,i)=>i%3===0 || cell.left>cells[i-1].right), 'Rule columns are separated');
        const seer = button(dialog(page),'预言家 第1张');
        if (page === guest) {
            const face = seer.locator('.card-face');
            const neighbor = await cards(page).first().boundingBox();
            await seer.hover();
            await page.waitForFunction(el => {
                const style = getComputedStyle(el);
                return style.boxShadow !== 'none' && style.transform !== 'none' && new DOMMatrix(style.transform).m42 < 0;
            },await face.elementHandle());
            assert.deepEqual(await cards(page).first().boundingBox(),neighbor);
            await page.emulateMedia({reducedMotion:'reduce'});
            assert.deepEqual(await face.evaluate(el => [getComputedStyle(el).transform,getComputedStyle(el).boxShadow !== 'none']),['none',true]);
            const background = el => getComputedStyle(el).backgroundColor;
            assert.equal(await seer.evaluate(background),await button(dialog(page),'狼人 第1张').evaluate(background),
                'Reduced-motion hover should add only the card shadow');
        }
        await seer.scrollIntoViewIfNeeded();
        const scrollTop = () => dialog(page).locator('.deck-body').evaluate(el => el.scrollTop);
        const before = await scrollTop();
        if (page === spectator) await seer.tap();
        else await seer.press('Enter');
        const detail = page.getByRole('dialog',{name:'预言家',exact:true});
        await detail.locator('.stage-art').waitFor();
        const close=button(detail,'关闭角色详情');
        const hit=await close.boundingBox(), cross=await close.locator('svg').boundingBox();
        assert.ok(Math.abs(hit.x+hit.width/2-cross.x-cross.width/2)<1 && Math.abs(hit.y+hit.height/2-cross.y-cross.height/2)<1);
        await detail.getByText('CHARACTER',{exact:true}).waitFor();
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowRight');
        assert.equal(await detail.locator('.navigator').count(),0);
        await detail.getByText(/预言家 · 第 1 张/).waitFor();
        assert.equal(await detail.getByTitle('初始阵营').innerText(),'好人阵营');
        assert.equal(await detail.locator('.ability').innerText(),roles.seer.summary);
        assert.equal(await detail.locator('dd').innerText(),skills.inspect_alignment.effect);
        assert.equal(await detail.locator('.reference-play').innerText(),roles.seer.play);
        assert.equal(await button(detail,'已锁定').count(),page === host ? 1 : 0);
        if (page === spectator) await button(detail,'关闭角色详情').tap();
        else await page.keyboard.press('Escape');
        await detail.waitFor({state:'detached'});
        assert.ok(await seer.evaluate(el => el === document.activeElement));
        assert.equal(await scrollTop(),before);
        if (page === host) await dialog(host).screenshot({path:fileURLToPath(new URL('deck-standard.png',previews))});
        if (page !== spectator) {
            await page.keyboard.press('Escape');
            await dialog(page).waitFor({state:'detached'});
            assert.ok(await trigger.evaluate(el=>el===document.activeElement));
        }
    }
    assert.ok(await button(guest,'配牌与房规').isDisabled());
    await button(host,'配牌与房规').click();
    const settings = host.getByRole('dialog',{name:'配牌与房规',exact:true});
    await settings.getByLabel('板型',{exact:true}).waitFor();
    assert.equal(await settings.locator('.role-art, .deck-card').count(),0);
    await host.getByText('编辑角色张数',{exact:true}).click();
    const villagers = settings.getByRole('spinbutton',{name:'平民',exact:true});
    const explosion = settings.getByLabel('自爆吞警徽');
    assert.deepEqual(await explosion.locator('option').allTextContents(),['固定单爆','固定双爆']);
    await villagers.fill('3');
    assert.equal(await explosion.inputValue(),'double');
    await button(host,'应用配牌与房规').click();
    await dialog(spectator).getByText('自定义板 11 张',{exact:true}).waitFor();
    await dialog(spectator).getByText('自爆吞警徽 固定双爆',{exact:true}).waitFor();
    // The spectator can receive the broadcast before the host applies it to the editor.
    await host.waitForFunction(()=>document.querySelectorAll('.live-board .seat-wrap').length===11);
    await settings.locator('button[aria-busy="false"]').filter({hasText:'应用配牌与房规'}).waitFor();
    await villagers.fill('8');
    assert.equal(await explosion.inputValue(),'double');
    await host.getByLabel('女巫自救').selectOption('first_night_only');
    await explosion.selectOption('single');
    await settings.getByLabel('警长',{exact:true}).uncheck();
    assert.ok(await explosion.isDisabled());
    await settings.getByText(/^已配 16 张/).waitFor();
    await button(host,'应用配牌与房规').click();
    await dialog(spectator).getByText('自定义板 16 张',{exact:true}).waitFor();
    await host.waitForFunction(()=>document.querySelectorAll('.live-board .seat-wrap').length===16);
    await button(host,'关闭配置').click();
    await dialog(spectator).getByText('自爆吞警徽 固定单爆',{exact:true}).waitFor();
    await button(host,'配牌与房规').click();
    assert.ok(await explosion.isDisabled());
    assert.equal(await explosion.inputValue(),'single');
    await settings.getByLabel('警长',{exact:true}).check();
    assert.ok(await explosion.isEnabled());
    assert.equal(await explosion.inputValue(),'single');
    await button(host,'应用配牌与房规').click();
    await dialog(spectator).getByText('警长 开启',{exact:true}).waitFor();
    await button(host,'关闭配置').click();
    assert.equal(await cards(spectator).count(),16);
    assert.equal(await cards(spectator).filter({hasText:'平民'}).count(),8);
    await spectator.screenshot({path:fileURLToPath(new URL('deck-mobile.png',previews))});
    const scroll = dialog(spectator).locator('.deck-body');
    assert.ok(await scroll.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollWidth===el.clientWidth));
    await cards(spectator).last().scrollIntoViewIfNeeded();
    const lastCard = cards(spectator).last().getByRole('button');
    const offset = await scroll.evaluate(el => el.scrollTop);
    assert.ok(offset > 0);
    await lastCard.tap();
    await button(spectator,'关闭角色详情').tap();
    assert.ok(await lastCard.evaluate(el => el === document.activeElement));
    assert.equal(await scroll.evaluate(el => el.scrollTop),offset);
    await rules(spectator).last().scrollIntoViewIfNeeded();
    assert.ok(await scroll.evaluate(el=>el.scrollTop>0));
    assert.ok((await rules(spectator).allTextContents()).includes('女巫自救 仅首夜'));

    await configure(host,'six_player_open');
    const others = await Promise.all(Array.from({length:4},(_,i)=>player(context,origin,server.url,'发牌'+i)));
    await Promise.all(others.map(page=>enter(page,room)));
    await seatAndReady([host,guest,...others],6);
    await button(host,'开始发牌').click();
    await spectator.locator('.live-table[data-running="true"]').waitFor();
    for (const page of [host,guest,spectator]) {
        if (page !== spectator) await button(page,'配牌').click();
        await dialog(page).getByText('六人明牌场 6 张',{exact:true}).waitFor();
        assert.equal(await cards(page).filter({hasText:'狼人'}).count(),2);
        const labels = await rules(page).allTextContents();
        assert.ok(labels.includes('胜利条件 屠城'));
        assert.ok(labels.includes('自爆吞警徽 固定单爆'));
        await button(dialog(page),'狼人 第1张').click();
        assert.equal(await button(page,'已锁定').count(),0);
        await button(page,'关闭角色详情').click();
    }
    await button(dialog(host),'关闭配牌').click();
    await button(host,'房间管理').click();
    await button(host,'中止本局').click(); await host.locator('[data-confirm]').click();
    await spectator.locator('.live-table[data-running="false"]').waitFor();
    await configure(host,'standard');
    await dialog(spectator).getByText('标准场 12 张',{exact:true}).waitFor();
    assert.deepEqual(await rules(spectator).allTextContents(),standardRules);
    await button(dialog(spectator),'关闭配牌').click();
    assert.ok(await button(spectator,'配牌').evaluate(el=>el===document.activeElement));
});

test('preset variants apply their rules, show their decks and deal the first night', {timeout:240000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const imageErrors = [];
    context.on('response', r => { if (r.request().resourceType()==='image' && !r.ok()) imageErrors.push(r.url()); });
    context.on('requestfailed', r => { if (r.resourceType()==='image' && !r.failure()?.errorText.includes('ABORTED')) imageErrors.push(r.url()); });
    const {host,pages} = await createTable(context,origin,server.url,{}, {admin:true});
    const presets = [
        {key:'twelve_awakened_lonely_maiden', name:'觉醒孤独少女', step:'idol', sheriff:true, badge:'double', actor:'awakened_lonely_maiden', skill:'choose_idol',
            deck:{werewolf:4,villager:3,seer:1,witch:1,dream_weaver:1,hunter:1,awakened_lonely_maiden:1}},
        {key:'awakened_lonely_maiden', name:'10人觉醒孤独少女', step:'idol', sheriff:false, actor:'awakened_lonely_maiden', skill:'choose_idol',
            deck:{werewolf:3,villager:3,seer:1,witch:1,dream_weaver:1,awakened_lonely_maiden:1}},
        {key:'cursed_fox_crow', name:'咒狐乌鸦', step:'bindings', sheriff:true, actor:'crow', skill:'crow_curse',
            deck:{werewolf:2,wolf_king:1,villager:4,seer:1,witch:1,hunter:1,crow:1,cursed_fox:1}},
        {key:'ten_knight_white_wolf_king', name:'10人骑士白狼王', step:'wolves', sheriff:false, actor:'werewolf', skill:'wolf_attack',
            deck:{seer:1,witch:1,knight:1,fool:1,villager:3,werewolf:2,white_wolf_king:1}},
        {key:'ten_miracle_merchant', name:'10人奇迹商人', step:'grant', sheriff:true, badge:'double', selfSave:'first_night_only', actor:'miracle_merchant', skill:'grant_skill',
            deck:{seer:1,witch:1,miracle_merchant:1,villager:4,werewolf:2,wolf_king:1}},
        {key:'salon_night', name:'沙龙之夜', step:'redirect', sheriff:true, badge:'double', victory:'eliminate_faction', actor:'time_wolf_consort', skill:'redirect_to_caster',
            deck:{werewolf:1,awakened_wolf_beauty:1,sun_devouring_maid:1,time_wolf_consort:1,awakened_seer:1,mirror_maiden:1,witch:1,miracle_merchant:1,dream_weaver:1,cursed_fox:1,demon_hunter:2}},
    ];
    for (const {key,name,step,sheriff,badge='single',selfSave='forbidden',victory='eliminate_group',actor,skill,deck} of presets) {
        const expected = Object.entries(deck).flatMap(([role,copies]) => Array(copies).fill(role)).sort();
        const count = expected.length;
        await configure(host,key,true);
        await button(host,'配牌与房规').click();
        assert.equal(await host.getByLabel('公开票型').isChecked(),false,key);
        const select = host.getByLabel('板型',{exact:true});
        await select.selectOption(key);
        await host.locator('.rule-grid:not(:disabled)').waitFor();
        await host.getByText('已配 '+count+' 张',{exact:false}).waitFor();
        assert.equal(await host.getByLabel('警长',{exact:true}).isChecked(),sheriff,key);
        assert.equal(await host.getByLabel('自爆吞警徽').inputValue(),badge,key);
        assert.equal(await host.getByLabel('胜利条件').inputValue(),victory,key);
        assert.equal(await host.getByLabel('女巫自救').inputValue(),selfSave,key);
        assert.ok(await host.getByLabel('公开票型').isChecked(),key);
        await button(host,'应用配牌与房规').click();
        await host.locator('.live-table[data-preset="'+key+'"]').waitFor();
        await button(host,'关闭配置').click();

        const guest = pages[0];
        await button(guest,'配牌').click();
        const view = guest.getByRole('dialog',{name:'配牌',exact:true});
        await view.getByText(name+' '+count+' 张',{exact:true}).waitFor();
        const labels = await view.getByRole('list',{name:'本局房规'}).getByRole('listitem').allTextContents();
        assert.ok(['胜利条件 '+(victory==='eliminate_group'?'屠边':'屠城'),'警长 '+(sheriff?'开启':'关闭'),
            '女巫自救 '+(selfSave==='first_night_only'?'仅首夜':'禁止'),'自爆吞警徽 '+(badge==='double'?'固定双爆':'固定单爆'),
            '出局亮牌 关闭'].every(r=>labels.includes(r)),key);
        const visible = await view.locator('.card-name').allTextContents();
        assert.deepEqual(visible.sort(),expected.map(role=>roles[role].name).sort(),key);
        await button(guest,'关闭配牌').click();

        await seatAndReady(pages,count);
        await button(host,'开始发牌').click();
        await host.locator('[data-step="'+step+'"]').waitFor();
        const hands = await Promise.all(pages.slice(0,count).map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
        assert.deepEqual([...hands].sort(),expected,key);
        const hand = pages[hands.indexOf(actor)].locator('[data-hand]');
        const ability = hand.locator('[data-ability="'+skill+'"]');
        assert.ok(await ability.isEnabled(),key);
        const glyph = ability.locator('use');
        assert.ok((await glyph.getAttribute('href')).endsWith('#'+skill),key);
        await pages[hands.indexOf(actor)].waitForFunction(id=>document.querySelector('[data-ability="'+id+'"] use')?.getBBox().width>0,skill);
        if (actor === 'awakened_lonely_maiden' || actor === 'crow') {
            const awakened = actor === 'awakened_lonely_maiden';
            assert.equal(await hand.locator('.awakening-mark').isVisible(), awakened, key);
            const portrait = hand.locator(`.role-art img[src*="/${awakened ? 'lonely_maiden' : 'crow'}-"]`);
            assert.ok(await portrait.evaluate(async img => {
                await img.decode();
                return img.naturalWidth > 0;
            }));
        }
        await button(host,'房间管理').click();
        await button(host,'中止本局').click(); await host.locator('[data-confirm]').click();
        await host.locator('.live-table[data-running="false"]').waitFor();
    }
    assert.deepEqual(imageErrors,[]);
});
