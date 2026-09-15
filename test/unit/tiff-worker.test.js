const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Worker } = require('node:worker_threads');
const fs = require('node:fs/promises');
const path = require('node:path');

async function fixtureBuffer(name) {
    const bytes = await fs.readFile(path.join(__dirname, '..', 'fixtures', `${name}.tif`));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function startWorker(t) {
    const worker = new Worker(path.join(__dirname, '..', 'worker-harness.cjs'));
    t.after(() => worker.terminate());
    const messages = [];
    const waiting = new Set();
    worker.on('message', message => {
        messages.push(message);
        for (const listener of Array.from(waiting)) listener(message);
    });
    return {
        messages,
        send: (message, transfer) => worker.postMessage(message, transfer),
        wait(type, key, version) {
            const matches = message => message.type === type && message.key === key && (version === undefined || message.version === version);
            const prior = messages.find(matches);
            if (prior) return Promise.resolve(prior);
            return new Promise(resolve => {
                const listener = message => {
                    if (matches(message)) { waiting.delete(listener); resolve(message); }
                };
                waiting.add(listener);
            });
        }
    };
}

test('worker reports preview then complete range and transfers correct rendered pixels', { timeout: 10000 }, async t => {
    const worker = startWorker(t);
    const buffer = await fixtureBuffer('stack');
    worker.send({ type: 'open', key: 'a', buffer }, [buffer]);
    assert.equal(buffer.byteLength, 0);
    const ready = await worker.wait('ready', 'a');
    assert.deepEqual(ready.range, { min: 0, max: 100 });
    const loaded = await worker.wait('loaded', 'a');
    assert.deepEqual(loaded.range, { min: 0, max: 300 });
    assert.ok(worker.messages.indexOf(ready) < worker.messages.indexOf(loaded));
    worker.send({ type: 'render', version: 1, layer: 2, exposure: 0, mode: 'stack', samples: [{ key: 'a', range: loaded.range }] });
    const rendered = await worker.wait('rendered', 'a', 1);
    assert.equal(rendered.index, 1);
    assert.deepEqual(Array.from(rendered.pixels).filter((_, i) => i % 4 === 0), [85, 106, 128, 170]);
    worker.send({ type: 'render', version: 2, layer: 2, exposure: -1, mode: 'stack', samples: [{ key: 'a', range: loaded.range }] });
    const darker = await worker.wait('rendered', 'a', 2);
    assert.deepEqual(Array.from(darker.pixels).filter((_, i) => i % 4 === 0), [42, 53, 64, 85]);
});

test('removing a hidden sample cancels it and resuming loads only the remaining sample', { timeout: 10000 }, async t => {
    const worker = startWorker(t);
    const buffer = await fixtureBuffer('stack');
    worker.send({ type: 'visibility', visible: false });
    worker.send({ type: 'open', key: 'removed', buffer });
    worker.send({ type: 'remove', key: 'removed' });
    worker.send({ type: 'open', key: 'kept', buffer });
    worker.send({ type: 'visibility', visible: true });
    await worker.wait('loaded', 'kept');
    assert.equal(worker.messages.some(message => message.key === 'removed'), false);
});

test('1024x brightness preserves faint values and can reset across comparison samples', { timeout: 10000 }, async t => {
    const worker = startWorker(t);
    const sampleKeys = ['a', 'b'];
    for (const key of sampleKeys) {
        worker.send({ type: 'open', key, buffer: await fixtureBuffer('stack') });
        await worker.wait('loaded', key);
    }
    const request = {
        type: 'render', layer: 1, mode: 'shared', sharedRange: { min: 0, max: 102400 },
        samples: sampleKeys.map(key => ({ key, range: { min: 0, max: 300 } }))
    };
    for (const [version, exposure, expected] of [
        [1, 5, [0, 2, 4, 8]],
        [2, 10, [0, 64, 128, 255]],
        [3, 0, [0, 0, 0, 0]]
    ]) {
        worker.send({ ...request, version, exposure });
        for (const key of sampleKeys) {
            const frame = await worker.wait('rendered', key, version);
            assert.deepEqual(Array.from(frame.pixels).filter((_, i) => i % 4 === 0), expected);
            assert.deepEqual(Array.from(frame.pixels).filter((_, i) => i % 4 === 3), [255, 255, 255, 255]);
        }
    }
});

test('rapid rendering requests finish on the latest layer and cancelled samples stay absent', { timeout: 10000 }, async t => {
    const worker = startWorker(t);
    worker.send({ type: 'open', key: 'a', buffer: await fixtureBuffer('stack') });
    const loaded = await worker.wait('loaded', 'a');
    for (let version = 1; version <= 40; version++) {
        worker.send({ type: 'render', version, layer: version % 3 + 1, exposure: 0, mode: 'stack', samples: [{ key: 'a', range: loaded.range }] });
    }
    const last = await worker.wait('rendered', 'a', 40);
    assert.equal(last.index, 1);
    assert.ok(worker.messages.filter(message => message.type === 'rendered').length < 40);
});

test('replacing a queued sample key cancels its old load', { timeout: 10000 }, async t => {
    const worker = startWorker(t);
    worker.send({ type: 'visibility', visible: false });
    worker.send({ type: 'open', key: 'a', buffer: await fixtureBuffer('stack') });
    worker.send({ type: 'open', key: 'a', buffer: await fixtureBuffer('short-stack') });
    worker.send({ type: 'visibility', visible: true });
    const loaded = await worker.wait('loaded', 'a');
    assert.equal(loaded.count, 2);
    assert.deepEqual(loaded.range, { min: 0, max: 2000 });
    assert.equal(worker.messages.filter(message => message.type === 'ready').length, 1);
});

test('failed loading does not prevent another sample from loading and rendering', { timeout: 10000 }, async t => {
    const worker = startWorker(t);
    worker.send({ type: 'open', key: 'bad', buffer: new ArrayBuffer(16) });
    await worker.wait('loadError', 'bad');
    worker.send({ type: 'open', key: 'good', buffer: await fixtureBuffer('stack') });
    const loaded = await worker.wait('loaded', 'good');
    worker.send({ type: 'render', version: 1, layer: 1, exposure: 0, mode: 'stack', samples: [
        { key: 'bad', range: loaded.range }, { key: 'good', range: loaded.range }
    ] });
    await worker.wait('rendered', 'good', 1);
    assert.equal(worker.messages.some(message => message.key === 'bad' && message.type === 'rendered'), false);
});
