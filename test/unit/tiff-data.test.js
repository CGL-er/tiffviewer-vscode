const assert = require('node:assert/strict');
const { test, before } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
let data;
before(async () => { data = await import('../../media/tiff-data.mjs'); });
async function load(name, options) {
    const bytes = await fs.readFile(path.join(__dirname, '..', 'fixtures', `${name}.tif`));
    return data.openTiff(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), options);
}

for (const [type, expected] of Object.entries({
    uint8: [0, 64, 128, 255], uint16: [0, 1000, 32768, 65535], uint32: [0, 65536, 2147483648, 4294967295],
    int8: [-128, -1, 0, 127], int16: [-32768, -100, 0, 32767], int32: [-2147483648, -100000, 0, 2147483647],
    float16: [-1, 0, 0.5, 2], float32: [-5.5, 0, 0.5, 100.25], float64: [-1e100, -0.25, 0.5, 1e100]
})) {
    for (const endian of ['le', 'be']) {
        test(`${type} ${endian}: exact samples and full numeric range`, async () => {
            const stack = await load(`${type}-${endian}`);
            const frame = await stack.getFrame(0);
            assert.deepEqual(Array.from(frame.channels[0]), expected);
            assert.deepEqual(stack.range, { min: expected[0], max: expected.at(-1) });
            const rgba = data.renderPixels(frame, stack.range);
            assert.equal(rgba[0], 0);
            assert.equal(rgba[12], 255);
        });
    }
}

for (const type of ['uint16', 'uint32', 'int16', 'float32', 'float64']) {
    for (const endian of ['le', 'be']) {
        test(`${type} ${endian}: deflate and predictor`, async () => {
            const stack = await load(`${type}-predictor-${endian}`);
            assert.deepEqual(Array.from((await stack.getFrame(0)).channels[0]), [1, 300, 301, 1000, 2, 8000]);
        });
    }
}

for (const endian of ['le', 'be']) {
    test(`packed 12-bit ${endian}`, async () => {
        const stack = await load(`packed12-${endian}`);
        assert.deepEqual(Array.from((await stack.getFrame(0)).channels[0]), [0, 1, 2048, 4095, 5, 7, 100, 500]);
    });
}

test('1-bit rows honor byte padding', async () => {
    const stack = await load('bilevel');
    assert.deepEqual(Array.from((await stack.getFrame(0)).channels[0]), [0, 1, 0, 1, 0, 1]);
});
test('legacy CCITT group 3 and group 4 compression remains supported', async () => {
    for (const name of ['group3', 'group4']) {
        const stack = await load(name);
        const frame = await stack.getFrame(0);
        const rgba = data.renderPixels(frame, { min: 0, max: 1 });
        assert.deepEqual(Array.from(rgba).filter((_, i) => i % 4 === 0), [0, 255, 0, 255, 0, 255]);
    }
});
test('white-is-zero polarity and brightness', async () => {
    const stack = await load('white-is-zero');
    const frame = await stack.getFrame(0);
    const rgba = data.renderPixels(frame, stack.range, -1);
    assert.equal(rgba[0], 128);
    assert.equal(rgba[12], 0);
});
test('invalid floating-point and nodata samples do not affect normalization', async () => {
    for (const [name, range] of [['nonfinite', { min: -2, max: 2 }], ['nodata', { min: 0, max: 100 }]]) {
        const stack = await load(name);
        assert.deepEqual(stack.range, range);
        const rgba = data.renderPixels(await stack.getFrame(0), range);
        assert.equal(rgba[3], 0);
        assert.equal(rgba.at(-1), 255);
    }
});
test('constant images keep their intensity using the data type range', async () => {
    const stack = await load('constant');
    const frame = await stack.getFrame(0);
    assert.equal(data.renderPixels(frame, data.displayRange(frame, stack.range, null, 'stack'))[0], 128);
});
test('RGB16 and planar RGB keep channel order and colors', async () => {
    for (const name of ['rgb16', 'rgb-planar']) {
        const stack = await load(name);
        const frame = await stack.getFrame(0);
        assert.deepEqual(Array.from(data.renderPixels(frame, data.displayRange(frame, stack.range, null, 'stack'))),
            [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 128, 128, 128, 255]);
    }
});
test('RGBA and grayscale alpha are preserved', async () => {
    const rgb = await (await load('rgba')).getFrame(0);
    assert.equal(data.renderPixels(rgb, { min: 0, max: 255 })[3], 128);
    const gray = await load('gray-alpha');
    assert.deepEqual(gray.range, { min: 20, max: 40 });
    assert.deepEqual(Array.from(data.renderPixels(await gray.getFrame(0), gray.range)).filter((_, i) => i % 4 === 3), [0, 128, 255]);
    const associated = await load('gray-associated-alpha');
    assert.deepEqual(associated.range, { min: 20 * 255 / 128, max: 40 });
});
test('stack range is stable across layers and shared mode preserves intensity differences', async () => {
    const a = await load('stack');
    const b = await load('short-stack');
    assert.equal(a.frames.length, 3);
    assert.equal(b.frames.length, 2);
    assert.deepEqual(a.range, { min: 0, max: 300 });
    const shared = data.mergeRanges([a.range, b.range]);
    assert.deepEqual(shared, { min: 0, max: 2000 });
    const frame = await a.getFrame(0);
    assert.equal(data.renderPixels(frame, data.displayRange(frame, a.range, shared, 'shared'))[12], 13);
    assert.equal(data.renderPixels(frame, data.displayRange(frame, a.range, shared, 'stack'))[12], 85);
    assert.equal(data.layerIndex(3, b.frames.length), 1);
});
test('tiled LZW, BigTIFF, variable page sizes and overviews', async () => {
    const tiled = await load('tiled');
    assert.deepEqual(Array.from((await tiled.getFrame(0)).channels[0]), Array.from({ length: 32 * 48 }, (_, i) => i));
    assert.deepEqual(Array.from((await (await load('bigtiff')).getFrame(0)).channels[0]), [0, 1000, 32768, 65535]);
    const variable = await load('variable-size');
    assert.equal((await variable.getFrame(0)).width, 3);
    assert.equal((await variable.getFrame(1)).height, 4);
    assert.equal((await load('overview')).frames.length, 1);
});
test('unsupported and invalid files produce errors instead of incorrect pixels', async () => {
    await assert.rejects(load('uint64-unsupported'), /Unsupported TIFF sample type/);
    await assert.rejects(data.openTiff(new ArrayBuffer(16)));
});
test('all-invalid samples and extreme float ranges remain deterministic', () => {
    const frame = { width: 3, height: 1, channels: [new Float64Array([-1e308, 0, 1e308])], gray: true, bits: 64, format: 3 };
    assert.deepEqual(Array.from(data.renderPixels(frame, { min: -1e308, max: 1e308 })), [0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
    assert.equal(data.mergeRanges([null, { min: Infinity, max: -Infinity }]), null);
});

test('first layer is available before full-stack scanning and concurrent reads share decoded data', async () => {
    let requests;
    let reads = 0;
    const progress = [];
    const stack = await load('stack', {
        onReady(preview) {
            assert.equal(preview.complete, false);
            assert.equal(preview.frames.length, 3);
            assert.deepEqual(preview.range, { min: 0, max: 100 });
            assert.equal(preview.frames[1].range, null);
            const image = preview.frames[1].image;
            const read = image.readRasters.bind(image);
            image.readRasters = options => { reads++; return read(options); };
            requests = [preview.getFrame(1), preview.getFrame(1)];
        },
        onProgress(current) { progress.push(current); }
    });
    const [first, second] = await Promise.all(requests);
    assert.equal(first, second);
    assert.equal(reads, 1);
    assert.equal(stack.complete, true);
    assert.deepEqual(stack.range, { min: 0, max: 300 });
    assert.deepEqual(progress, [1, 2, 3]);
});

test('cancelling after preview stops further range scanning', async () => {
    const abort = new AbortController();
    const progress = [];
    await assert.rejects(load('stack', {
        signal: abort.signal,
        onProgress(current) { progress.push(current); abort.abort(); }
    }), { name: 'AbortError' });
    assert.deepEqual(progress, [1]);
});

test('hidden scanning resumes without reopening the stack', async () => {
    const { createWorkScheduler, yieldToEventLoop } = await import('../../media/work-scheduler.mjs');
    const scheduler = createWorkScheduler();
    let preview;
    let resolveReady;
    const ready = new Promise(resolve => { resolveReady = resolve; });
    const loading = load('stack', {
        checkpoint: scheduler.checkpoint,
        onReady(stack) { preview = stack; scheduler.setPaused(true); resolveReady(); }
    });
    await ready;
    await yieldToEventLoop();
    assert.equal(preview.complete, false);
    assert.equal(preview.frames[1].range, null);
    scheduler.setPaused(false);
    const stack = await loading;
    assert.equal(stack, preview);
    assert.deepEqual(stack.range, { min: 0, max: 300 });
});

test('cancelling a paused job does not leave a waiting task or abort listener', async () => {
    const { createWorkScheduler } = await import('../../media/work-scheduler.mjs');
    const { getEventListeners } = require('node:events');
    const scheduler = createWorkScheduler();
    scheduler.setPaused(true);
    const abort = new AbortController();
    const waiting = scheduler.checkpoint(abort.signal);
    abort.abort();
    await assert.rejects(waiting, { name: 'AbortError' });
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
    scheduler.setPaused(false);
    await scheduler.checkpoint();
});

test('batched rendering matches synchronous pixels across batch boundaries', async () => {
    const count = 513 * 257;
    const values = [-Infinity, -4, 0, 0.5, 42, NaN, Infinity, 1000];
    const channel = Float32Array.from({ length: count }, (_, i) => values[i % values.length]);
    const alpha = Float32Array.from({ length: count }, (_, i) => i % 3 / 2);
    for (const gray of [true, false]) {
        const frame = {
            width: 513, height: 257, bits: 32, format: 3, gray,
            photometric: gray ? 0 : 2, noData: 42, alpha, associatedAlpha: true,
            channels: gray ? [channel] : [channel, channel.slice().reverse(), channel]
        };
        const range = { min: -4, max: 2000 };
        assert.deepEqual(await data.renderPixelsAsync(frame, range, -0.5), data.renderPixels(frame, range, -0.5));
    }
});

test('pixel conversion can be cancelled partway through a large layer', async () => {
    const abort = new AbortController();
    const frame = { width: 512, height: 512, bits: 16, format: 1, gray: true, channels: [new Uint16Array(512 * 512)] };
    let checkpoints = 0;
    await assert.rejects(data.renderPixelsAsync(frame, { min: 0, max: 65535 }, 0, {
        signal: abort.signal,
        async checkpoint(signal) {
            if (++checkpoints === 3) abort.abort();
            signal.throwIfAborted();
        }
    }), { name: 'AbortError' });
    assert.equal(checkpoints, 3);
});

test('range statistics can be cancelled within a layer before progress advances', async () => {
    const abort = new AbortController();
    const progress = [];
    let scanning = false;
    let checkpoints = 0;
    await assert.rejects(load('stack', {
        signal: abort.signal,
        onReady(stack) {
            stack.frames[1].image.readRasters = async () => {
                scanning = true;
                return [new Uint16Array(512 * 512)];
            };
        },
        onProgress(current) { progress.push(current); },
        async checkpoint(signal) {
            if (scanning && ++checkpoints === 2) abort.abort();
            signal.throwIfAborted();
        }
    }), { name: 'AbortError' });
    assert.equal(checkpoints, 2);
    assert.deepEqual(progress, [1]);
});
