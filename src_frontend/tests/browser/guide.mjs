import assert from 'node:assert/strict';
import test from 'node:test';
import { mirrorRoom } from '../fixtures/mirror-room.mjs';
import { dist, openReleaseBrowser } from '../release-browser.mjs';

test('role titles use the same palette in the table deck and the toolbar guide', async t => {
    const { origin, context } = await openReleaseBrowser(t, {reducedMotion:'reduce'});
    const page = await context.newPage();
    await mirrorRoom(page, origin, {scene:'waiting'});
    const gallery = page.getByRole('dialog', {name:'预言家', exact:true});
    const palette = () => gallery.locator('.section-title').evaluate(el => ({
        name: getComputedStyle(el.querySelector('h2 .caption-frame > bdi')).color,
        subtitle: getComputedStyle(el.querySelector('small')).color,
        accent: getComputedStyle(el, '::before').backgroundColor,
    }));
    await page.getByRole('button', {name:'配牌', exact:true}).click();
    await page.getByRole('button', {name:'预言家 第1张'}).click();
    const deck = await palette();
    assert.equal(await gallery.locator('.brief').count(),0);
    await page.getByRole('button', {name:'关闭角色详情'}).click();
    await page.getByRole('button', {name:'关闭配牌', exact:true}).click();
    await page.locator('#tool-handle').click();
    await page.locator('#tool-guide').click();
    await page.getByRole('button', {name:'预言家', exact:true}).click();
    assert.deepEqual(deck, await palette());
    assert.equal(await gallery.locator('.brief').innerText(),await page.locator('.role-card[data-role=seer] .ability-preview').innerText());
});

test('guide retains a distinct emblem when both illustration sizes fail', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.route(/\/witch-[\w-]+\.(?:webp|png)$/,route => route.abort());
    await page.goto(origin + '/#/login?panel=guide');
    await page.locator('[data-role="witch"] .fallback').waitFor();
    await page.getByRole('button',{name:'女巫', exact:true}).click();
    const stage = page.locator('.stage .missing .role-emblem');
    assert.equal(await stage.locator('use').getAttribute('href'),'#witch');
    assert.ok((await stage.boundingBox()).width > 120);
});

test('touch navigation separates horizontal illustration swipes from vertical reading', {timeout:30000}, async t => {
    const { origin, context } = await openReleaseBrowser(t, {
        hasTouch:true, reducedMotion:'reduce', viewport:{width:390,height:670},
    });
    const page = await context.newPage();
    await page.goto(origin + '/#/login?panel=guide');
    await page.getByRole('button',{ name:'觉醒狼王', exact:true }).tap();
    const gallery = page.locator('dialog.gallery');
    await gallery.waitFor();
    const client = await context.newCDPSession(page);
    const swipe = async (x,y,dx,dy) => {
        for (let i = 0; i <= 12; i++) {
            await client.send('Input.dispatchTouchEvent',{
                type:i ? 'touchMove' : 'touchStart',
                touchPoints:[{x:x+dx*i/12,y:y+dy*i/12}],
            });
        }
        await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    };
    const role = () => gallery.getAttribute('aria-label');
    await swipe(260,180,-150,0);
    assert.notEqual(await role(),'觉醒狼王');
    await swipe(120,180,150,0);
    assert.equal(await role(),'觉醒狼王');
    const settled = gallery.locator('.folio').evaluate(el=>new Promise(resolve=>el.addEventListener('scrollend',()=>resolve(true),{once:true})));
    await swipe(166,415,0,-172);
    // A tap during kinetic scrolling stops the fling rather than activating the arrow.
    await settled;
    assert.equal(await role(),'觉醒狼王');
    assert.ok(await gallery.locator('.folio').evaluate(el=>el.scrollTop>0));
    await gallery.getByRole('button',{name:'上一个角色'}).tap();
    assert.notEqual(await role(),'觉醒狼王');
    assert.equal(await gallery.locator('.folio').evaluate(el=>el.scrollTop),0);

    // The tablet portrait sits to the left of the scrolling text column.
    await page.setViewportSize({width:820,height:1180});
    const art=await gallery.locator('.stage').boundingBox();
    await swipe(art.x+art.width*.75,art.y+art.height/2,-150,0);
    assert.equal(await role(),'觉醒狼王');
});
