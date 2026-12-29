import assert from 'node:assert/strict';
import test from 'node:test';
import { openReleaseBrowser } from './release-browser.mjs';
import { button } from './room-browser.mjs';

const valid = {id:'keep',language:'ja',provider:'deepseek',model:'custom-model',reasoningEffort:'off',
    revision:'original',apiKey:'fake-key',nickname:'日语席'};

// Use an isolated origin. Inspect committed rows, including any credentials invisible to the UI.
async function stored(page, rows = [], version = 4) {
    return page.evaluate(({rows,version}) => new Promise((resolve,reject) => {
        const open = indexedDB.open('lycan-ai-profiles',version);
        open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => open.result.createObjectStore('profiles',{keyPath:'id'});
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('profiles','readwrite'), store = tx.objectStore('profiles');
            for (const row of rows) store.put(row);
            const result = store.getAll();
            tx.oncomplete = () => {db.close();resolve(result.result);};
            tx.onabort = () => reject(tx.error);
        };
    }), {rows,version});
}

for (const version of [1,2,3]) test('reading v'+version+' clears keys without a new save and leaves other stores intact',async t=>{
    const {context,origin}=await openReleaseBrowser(t);
    const page=await context.newPage();
    await page.goto(origin);
    await stored(page,[valid,{id:'legacy',encrypted:[1,2,3]}],version);
    const slot=JSON.stringify(['lycan:human','fixture','123']);
    await page.evaluate(slot=>{
        sessionStorage.setItem(slot,'mock-identity');
        return new Promise((resolve,reject)=>{
            const open=indexedDB.open('lycan-game-recordings');
            open.onupgradeneeded=()=>open.result.createObjectStore('recordings').put('other-game','marker');
            open.onerror=()=>reject(open.error);
            open.onsuccess=()=>{open.result.close();resolve();};
        });
    },slot);
    await page.goto(origin+'/#/lobby?panel=ai');
    await button(page,'新增 AI').click();
    assert.deepEqual(await stored(page),[]);
    assert.deepEqual(await page.evaluate(slot=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('lycan-game-recordings');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
            const read=open.result.transaction('recordings').objectStore('recordings').get('marker');
            read.onsuccess=()=>{open.result.close();resolve([read.result,sessionStorage.getItem(slot)]);};
            read.onerror=()=>reject(read.error);
        };
    }),slot),['other-game','mock-identity']);
});

test('reading v4 purges legacy keys, preserves valid revisions and prevents stale writes',async t=>{
    const {context,origin}=await openReleaseBrowser(t);
    const page=await context.newPage();
    await page.goto(origin);
    const legacy = {...valid,language:undefined};
    const stale = {...valid,id:'stale',nickname:'旧编辑器'};
    await stored(page,[valid,stale,{...legacy,id:'v3'},{...valid,id:'v2',reasoningEffort:undefined},
        {id:'v1',encrypted:[1,2,3]}]);
    await page.goto(origin+'/#/lobby?panel=ai');
    await button(page,'查看 旧编辑器').click();
    assert.deepEqual(await stored(page),[valid,stale]);
    await button(page,'编辑').click();
    await stored(page,[{...legacy,id:stale.id}]);
    await button(page,'保存配置').click();
    await page.getByText('保存失败或配置已更新，请重新加载').waitFor();
    assert.deepEqual(await stored(page),[valid]);
    await page.reload();
    await button(page,'查看 日语席').waitFor();
    assert.deepEqual(await stored(page),[valid]);
});
