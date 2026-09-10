import { openTiff, displayRange, renderPixelsAsync, layerIndex } from './tiff-data.mjs';
import { createWorkScheduler, yieldToEventLoop } from './work-scheduler.mjs';

const samples = new Map();
const scheduler = createWorkScheduler();
let rendering = false;
let nextRender;
let renderAbort;

function send(type, sample, detail = {}, transfer = []) {
    if (samples.get(sample.key) === sample) self.postMessage({ type, key: sample.key, ...detail }, transfer);
}

async function loadSample(message) {
    samples.get(message.key)?.abort.abort();
    const sample = { key: message.key, abort: new AbortController(), lastProgress: 0 };
    samples.set(sample.key, sample);
    const signal = sample.abort.signal;
    try {
        await scheduler.checkpoint(signal);
        if (!(message.buffer instanceof ArrayBuffer)) throw new Error('Missing TIFF file data.');
        await openTiff(message.buffer, {
            signal,
            checkpoint: scheduler.checkpoint,
            onReady(stack) {
                sample.stack = stack;
                send('ready', sample, { count: stack.frames.length, range: stack.range });
            },
            onProgress(current, total) {
                const now = performance.now();
                if (current === 1 || current === total || now - sample.lastProgress >= 100) {
                    send('progress', sample, { current, total });
                    sample.lastProgress = now;
                }
            }
        });
        send('loaded', sample, { count: sample.stack.frames.length, range: sample.stack.range });
    } catch (error) {
        if (!signal.aborted) send('loadError', sample, { error: error.message || String(error) });
        sample.abort.abort();
        sample.stack = undefined;
        if (samples.get(sample.key) === sample) samples.delete(sample.key);
    }
}

async function renderLatest() {
    if (rendering) return;
    rendering = true;
    try {
        // At most one render is running and one is queued; slider scrubbing replaces stale work.
        while (nextRender) {
            const request = nextRender;
            nextRender = undefined;
            renderAbort = new AbortController();
            for (const item of request.samples) {
                const sample = samples.get(item.key);
                if (!sample?.stack) continue;
                const signal = AbortSignal.any([sample.abort.signal, renderAbort.signal]);
                try {
                    await scheduler.checkpoint(signal);
                    if (nextRender) break;
                    const index = layerIndex(request.layer, sample.stack.frames.length);
                    const frame = await sample.stack.getFrame(index);
                    signal.throwIfAborted();
                    const range = displayRange(frame, item.range, request.sharedRange, request.mode);
                    const pixels = await renderPixelsAsync(frame, range, request.exposure, {
                        signal, checkpoint: scheduler.checkpoint
                    });
                    send('rendered', sample, {
                        version: request.version, index, range, pixels,
                        width: frame.width, height: frame.height, orientation: frame.orientation, label: frame.label
                    }, [pixels.buffer]);
                } catch (error) {
                    if (!signal.aborted) send('renderError', sample, { version: request.version, error: error.message || String(error) });
                }
                if (nextRender) break;
                await yieldToEventLoop();
            }
        }
    } finally {
        renderAbort = undefined;
        rendering = false;
    }
}

self.addEventListener('message', event => {
    const message = event.data;
    if (message.type === 'open') void loadSample(message);
    else if (message.type === 'remove') {
        samples.get(message.key)?.abort.abort();
        samples.delete(message.key);
    } else if (message.type === 'visibility') scheduler.setPaused(!message.visible);
    else if (message.type === 'render') {
        renderAbort?.abort();
        nextRender = message;
        void renderLatest();
    }
});
