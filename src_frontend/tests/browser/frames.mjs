import assert from 'node:assert/strict';

export async function checkTabFrame(tab) {
    const frame=await tab.evaluate(async el=>{
        await Promise.all(el.getAnimations({subtree:true}).map(animation=>animation.finished));
        const corners=getComputedStyle(el,'::after');
        return {mask:corners.maskImage, opacity:corners.opacity, position:corners.position, height:el.getBoundingClientRect().height,
            border:getComputedStyle(el).borderBottomWidth};
    });
    assert.notEqual(frame.mask,'none');
    assert.equal(frame.opacity,'1');
    assert.equal(frame.position,'absolute');
    assert.equal(frame.border,'0px');
    assert.ok(frame.height>=44);
}

export async function readCardDiagonal(art) {
    const screenshot = await art.screenshot({ scale: 'css', animations: 'disabled' });
    return art.evaluate(async (_, png) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const { width, height } = image;
        const ctx = new OffscreenCanvas(width, height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        const samples = [];
        for (let y = 6; y < height - 6; y++) {
            const x = Math.round(y * width / height);
            const start = (y * width + x - 2) * 4;
            samples.push(...pixels.subarray(start, start + 5 * 4));
        }
        return samples;
    }, screenshot.toString('base64'));
}
