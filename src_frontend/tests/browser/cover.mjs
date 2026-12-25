import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { dist, openReleaseBrowser } from '../release-browser.mjs';

test('portrait cover, motion preference and failure fallback in Edge', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.setViewportSize({width:360, height:640});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(origin, {waitUntil:'networkidle'});
    const urls = await page.locator('.mirror image').evaluateAll(nodes => nodes.map(n => n.href.baseVal));
    assert.equal(urls.length,2);
    const sizes = await Promise.all(urls.map(async url => (await readFile(new URL(new URL(url,origin).pathname.slice(1),dist))).length));
    assert.ok(sizes[0] + sizes[1] <= 160 * 1024);
    assert.equal(await page.locator('.mirror').evaluate(el => el.getAnimations({subtree:true}).length),0);
    assert.equal(await page.locator('#cover-guide').count(),0);
    const guide = page.locator('#tool-guide');
    const rail = page.getByRole('navigation',{name:'侧栏工具'});
    const handle=page.locator('#tool-handle');
    const before = await handle.boundingBox();
    assert.equal(await rail.isVisible(),false);
    await handle.press('Enter');
    await guide.press('Enter');
    await page.getByRole('button',{name:'关闭侧栏'}).waitFor();
    assert.ok(await handle.isHidden() && await rail.isVisible());
    await page.getByRole('button',{name:'关闭侧栏'}).click();
    await page.locator('#tool-handle:focus').waitFor();
    assert.deepEqual(await handle.boundingBox(),before);
    await page.route('**/*.webp',route => route.abort());
    await page.reload();
    const enter = page.getByRole('button',{name:'进入游戏',exact:true});
    await enter.evaluate(el => {el.click();el.click();});
    const server = page.getByLabel('游戏服务器');
    await server.waitFor();
    assert.equal(await server.count(),1);
    await page.getByRole('button',{name:'返回封面'}).click();
    assert.ok(await enter.evaluate(el=>el === document.activeElement));
    await enter.press('Enter');
    assert.ok(await server.evaluate(el=>el === document.activeElement));
    for (const view of ['lobby','table']) {
        await page.goto(origin + '/#/' + view);
        await page.locator('.main-nav [aria-current=page]').waitFor();
        await page.getByRole('button',{name:'返回封面'}).press('Enter');
        await page.locator('#enter-game:focus').waitFor();
        assert.ok(page.url().endsWith('#/login'));
    }
});

test('cover fits the viewport and expanded login scrolls independently on a short touch screen', async t => {
    const {origin,context} = await openReleaseBrowser(t,{hasTouch:true,reducedMotion:'reduce'});
    const page = await context.newPage();
    await page.goto(origin);
    const enter = page.getByRole('button',{name:'进入游戏',exact:true});
    const title = page.getByRole('heading',{name:'狼人杀'});
    await enter.waitFor();
    for (const [width,height] of [[1920,810],[1280,720],[768,1024],[390,844],[844,390],[320,400]]) {
        await page.setViewportSize({width,height});
        const logo = await title.boundingBox(), gate = await enter.boundingBox();
        assert.ok(logo.y >= 0 && logo.y + logo.height < gate.y);
        assert.ok(gate.width >= 44 && gate.height >= 44 && gate.y + gate.height <= height);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
            document.documentElement.scrollHeight <= innerHeight));
    }
    await enter.tap();
    const server = page.getByLabel('游戏服务器');
    await server.selectOption('custom');
    await page.getByLabel('服务器地址').fill('mirror.'.repeat(13) + 'example.test');
    await page.getByText('高级注册选项',{exact:true}).tap();
    await page.getByText('使用已有身份凭据',{exact:true}).tap();
    const submit = page.getByRole('button',{name:'使用凭据登录'});
    await submit.scrollIntoViewIfNeeded();
    const box = await submit.boundingBox();
    assert.ok(box.height >= 44 && box.y >= 0 && box.y + box.height <= 400);
    assert.ok(await page.locator('.login-plane').evaluate(el => el.scrollTop > 0 && !scrollY &&
        el.scrollWidth === el.clientWidth));
    await page.getByRole('button',{name:'返回封面'}).tap();
    await page.locator('#enter-game:focus').waitFor();
});

test('expired automatic login keeps the form and error off the cover', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    const endpoint = origin.replace('http:', 'ws:') + '/ws/game';
    await page.routeWebSocket(endpoint, socket => {
        socket.onMessage(data => {
            const { op, request_id } = JSON.parse(String(data));
            socket.send(JSON.stringify({op, request_id, ok:false, error:'invalid_credentials'}));
        });
        socket.send(JSON.stringify({event:'hello', connection_id:'1', max_message_bytes:8192, max_chat_codepoints:500, max_chat_bytes:2048}));
    });
    await page.goto(origin);
    await page.evaluate(endpoint => {
        sessionStorage.setItem('lycan:server',endpoint);
        sessionStorage.setItem('lycan:user:' + endpoint,'123');
        sessionStorage.setItem(JSON.stringify(['lycan:human',endpoint,'123']),
            JSON.stringify({user_id:'123',token:'a'.repeat(64),recordingKey:'test'}));
    }, endpoint);
    await page.reload();
    await page.getByText('临时身份已失效，请重新注册',{exact:true}).waitFor();
    await page.getByLabel('昵称').waitFor();
    await page.setViewportSize({width:320,height:400});
    const form = page.locator('.login-card');
    const before = await form.boundingBox();
    const dismiss=page.getByRole('button',{name:'关闭提示'});
    assert.equal(await dismiss.evaluate(el=>getComputedStyle(el).borderWidth),'0px');
    const hit=await dismiss.boundingBox();
    assert.ok(hit.width>=44 && hit.height>=44);
    await dismiss.click();
    assert.deepEqual(await form.boundingBox(),before);
    assert.equal(await page.getByRole('status').count(),0);
    await page.getByRole('button',{name:'返回封面'}).click();
    await page.locator('#enter-game:focus').waitFor();
    assert.equal(await page.getByRole('status').count(),0);
});

test('wide cover upgrades both decoded textures and falls back when WebP is unavailable', async t => {
    const {origin,context} = await openReleaseBrowser(t,{viewport:{width:1920,height:1080}});
    const page = await context.newPage();
    await page.goto(origin);
    const enter = page.getByRole('button',{name:'进入游戏',exact:true});
    await enter.waitFor();
    const textures = () => page.locator('.mirror image').evaluateAll(nodes=>nodes.map(n=>n.href.baseVal));
    await page.waitForFunction(() => {
        const pairs = performance.getEntriesByType('resource').filter(e=>/\/(wolf_beauty|mirror_maiden)-[\w-]+\.webp$/.test(e.name));
        return new Set(pairs.map(e=>e.name)).size === 4;
    });
    await page.waitForFunction(async () => {
        const widths = await Promise.all([...document.querySelectorAll('.mirror image')].map(async n=>{
            const img = new Image();
            img.src = n.href.baseVal;
            await img.decode();
            return img.naturalWidth;
        }));
        return widths.length === 2 && widths.every(w=>w===1024);
    });
    assert.equal((await textures()).length,2);
    // Opening directly into a panel should defer the two large images until the cover is visible again.
    const enhanced = await textures();
    await page.goto('about:blank');
    await page.goto(origin+'/#/login?panel=guide',{waitUntil:'networkidle'});
    const close = page.getByRole('button',{name:'关闭侧栏'});
    await close.waitFor();
    const initial = await textures();
    assert.equal(initial.length,2);
    assert.ok(initial.every(url => !enhanced.includes(url)));
    await close.click();
    await page.waitForFunction(urls => [...document.querySelectorAll('.mirror image')].every(n=>urls.includes(n.href.baseVal)), enhanced);
    assert.deepEqual(await textures(),enhanced);
    await page.route('**/*.webp',route=>route.abort());
    await page.reload();
    await page.waitForFunction(()=>document.querySelectorAll('.mirror image[href$=".png"]').length===2);
    await enter.click();
    await page.getByLabel('游戏服务器').waitFor();
});

test('cover keeps one cast and reverses the shard transition, gallery arrows have separate targets', async t=>{
    const {origin,context}=await openReleaseBrowser(t,{viewport:{width:1280,height:800},reducedMotion:'no-preference'});
    const page=await context.newPage();
    await page.goto(origin,{waitUntil:'networkidle'});
    const mirror=await page.locator('.mirror svg').elementHandle();
    assert.equal(await page.locator('.mirror use[href$="-cast"]').count(),1);
    // Changing inherited properties repaints the SVG lights in Edge even when their bounds stay fixed.
    const lightVariables = () => mirror.evaluate(svg => {
        const style = getComputedStyle(svg.querySelector('.glints ellipse'));
        return Object.fromEntries([...style].filter(key => key.startsWith('--')).map(key => [key, style.getPropertyValue(key)]));
    });
    const initialLight = await lightVariables();
    if (await page.evaluate(()=>matchMedia('(hover:hover)').matches)){
        const portrait = page.locator('.mirror .portrait-layer');
        const still = await portrait.boundingBox();
        const pan = await page.evaluate(async()=>{
            const samples=[];
            const stage=document.querySelector('.mirror');
            const layers=stage.querySelectorAll('.shards, .facets, .flare');
            for(const x of [230,640,1140,90]){
                // Coalescing must preserve the last sample and an ongoing sweep must never restart a CSS ease.
                for (const clientX of [18,x]) window.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',clientX,clientY:400}));
                await new Promise(requestAnimationFrame);
                const offset = parseFloat(getComputedStyle(stage.querySelector('.pan')).translate);
                const reflections = [...layers].map(layer => parseFloat(getComputedStyle(layer).translate));
                samples.push([offset,reflections,(x/innerWidth-.5)*15]);
            }
            return samples;
        });
        assert.ok(pan.every(([x,layers,expected])=>Math.abs(x-expected)<.01 &&
            layers.every(dx=>Math.abs(dx+expected*1.7)<.01)),JSON.stringify(pan));
        assert.deepEqual(await lightVariables(), initialLight, 'pointer motion must not invalidate the lights');
        await page.mouse.move(5,20);
        await page.waitForFunction(()=>parseFloat(getComputedStyle(document.querySelector('.mirror .pan')).translate)<0);
        assert.deepEqual(await portrait.boundingBox(), still, 'only loose reflections follow the pointer');
        await page.setViewportSize({width:390,height:800});
        await page.waitForFunction(()=>[...document.querySelectorAll('.mirror :is(.pan, .shards, .facets, .flare)')]
            .every(layer => getComputedStyle(layer).translate === 'none'));
        await page.setViewportSize({width:1280,height:800});
    }
    const enter=page.getByRole('button',{name:'进入游戏',exact:true});
    const back=page.getByRole('button',{name:'返回封面'});
    const castSize=await mirror.boundingBox();
    const title = page.locator('.cover .identity');
    const initialTitle = await title.boundingBox();
    await enter.click();
    // A background zoom or full-screen dimmer can flash even if the final frame is correct.
    const frames = await mirror.evaluate(async svg=>{
        const snapshots=[];
        for(let i=0;i<10;i++){
            await new Promise(requestAnimationFrame);
            const box=svg.getBoundingClientRect();
            snapshots.push([box.width,box.height,getComputedStyle(document.querySelector('.auth-bg'),'::after').content]);
        }
        return snapshots;
    });
    assert.ok(frames.every(([w,h,veil])=>Math.abs(w-castSize.width)<.01 && Math.abs(h-castSize.height)<.01 && veil==='none'));
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.mirror .shards')).opacity==='0');
    assert.deepEqual(await lightVariables(), initialLight, 'opening login must not invalidate the lights');
    const titleWhileHidden = await title.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
    });
    assert.deepEqual(titleWhileHidden, initialTitle, 'title keeps its bounds throughout the crossfade');
    await back.click();
    const halfway=await mirror.evaluate(svg=>{
        const shard=svg.querySelector('.shards');
        const transition=shard.getAnimations().find(a=>a.transitionProperty==='opacity');
        if(!transition || !svg.isConnected) return false;
        transition.currentTime=transition.effect.getTiming().duration/2;
        const opacity=Number(getComputedStyle(shard).opacity);
        return opacity>0 && opacity<1;
    });
    assert.ok(halfway,'return must actually interpolate the same mirror');
    assert.deepEqual(await lightVariables(), initialLight, 'returning to the cover must not invalidate the lights');
    // Sample after checking the live transition so a busy renderer cannot finish it while we wait.
    const returningTitle = await title.evaluate(async el => {
        const samples = [];
        for (let n = 0; n < 7; n++) {
            await new Promise(requestAnimationFrame);
            const cover = getComputedStyle(el.closest('.cover'));
            samples.push(cover.visibility === 'visible' ? Number(cover.opacity) : 0);
        }
        return samples;
    });
    assert.ok(returningTitle.at(-1) > 0 && returningTitle.every((v,i) => !i || v >= returningTitle[i-1]));
    const returning=await mirror.boundingBox();
    assert.ok(Math.abs(returning.width-castSize.width)<.01);
    assert.ok(Math.abs(returning.height-castSize.height)<.01);
    await enter.click();
    await back.click();
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.mirror .shards')).opacity==='1');
    assert.ok(await mirror.evaluate(svg=>svg.isConnected));
    await page.locator('#tool-handle').click();
    await page.locator('#tool-guide').click();
    await page.getByRole('button',{name:'狼美人',exact:true}).click();
    assert.equal(await mirror.evaluate(svg=>getComputedStyle(svg.querySelector('.glints')).animationPlayState),'paused');
    await page.locator('.gallery .stage-art:not(.missing) .seal .halo').waitFor();
    assert.equal(await page.locator('.role-card .halo').count(),0);
    const previous=page.getByRole('button',{name:'上一个角色'});
    const initial=await previous.boundingBox();
    await previous.hover();
    await previous.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
    assert.deepEqual(await previous.boundingBox(),initial);
    await page.getByRole('button',{name:'关闭角色详情'}).click();
    await page.getByRole('button',{name:'白猫',exact:true}).click();
    const seal = page.locator('.gallery .stage-art.missing .seal');
    await seal.locator('.halo').waitFor();
    for(const [width,gap] of [[1280,16],[390,10],[320,10]]){
        await page.setViewportSize({width,height:800});
        // The artwork overshoots the desktop stage, but an emblem must stay centred throughout its own motion.
        const offsets = await seal.evaluate(el=>{
            for (const a of el.parentElement.getAnimations()) a.finish();
            const animations=el.getAnimations();
            const stage=el.closest('.stage').getBoundingClientRect();
            return [125,520,5300].map(t=>{
                for(const a of animations){a.pause();a.currentTime=t;}
                const art=el.getBoundingClientRect();
                return Math.hypot((art.left+art.right-stage.left-stage.right)/2,(art.top+art.bottom-stage.top-stage.bottom)/2);
            });
        });
        assert.ok(offsets.every(d=>d<1),JSON.stringify({width,offsets}));
        const actual=await page.locator('.gallery .arrows').evaluate(el=>{
            const [a,b]=[...el.children].map(item=>item.getBoundingClientRect());
            return [Math.round(b.left-a.right),Math.min(a.width,b.width),Math.min(a.height,b.height)];
        });
        assert.ok(actual[0]>=gap && actual[1]>=44 && actual[2]>=44);
    }
});
