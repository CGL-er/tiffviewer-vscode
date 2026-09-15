import { createIcons, ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, ZoomOut, ZoomIn, Maximize, Scan, X } from 'lucide';
import { mergeRanges } from './ranges.mjs';

const vscode = acquireVsCodeApi();
const saved = vscode.getState() || {};
const samples = new Map();
const element = id => document.getElementById(id);
const viewer = element('viewer');
const exposureMin = Number(element('brightnessSlider').min);
const exposureMax = Number(element('brightnessSlider').max);
const icons = { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, ZoomOut, ZoomIn, Maximize, Scan, X };
const number = value => Number(value.toPrecision(6)).toString();
let layer = Math.max(1, Math.round(Number(saved.layer) || 1));
let exposure = Math.max(exposureMin, Math.min(exposureMax, Number(saved.exposure) || 0));
let zoom = Math.max(0.02, Math.min(32, Number(saved.zoom) || 1));
let fit = saved.fit !== false;
let mode = ['stack', 'shared', 'raw'].includes(saved.mode) ? saved.mode : 'stack';
let renderVersion = 0;
let frameRequest;
let workerPromise;
let worker;
let workerError;
let sampleSequence = 0;
let hostVisible = true;

async function getWorker() {
    if (workerError) throw workerError;
    workerPromise ??= (async () => {
        const response = await fetch(document.querySelector('meta[name="tiff-worker"]').content);
        if (!response.ok) throw new Error(`Could not load TIFF worker (${response.status}).`);
        const url = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
        try {
            worker = new Worker(url);
        } finally {
            URL.revokeObjectURL(url);
        }
        worker.addEventListener('message', receiveWorkerMessage);
        const fail = event => {
            workerError = new Error(event.message || 'TIFF worker stopped unexpectedly. Reopen the viewer to retry.');
            worker.terminate();
            for (const sample of samples.values()) {
                sample.data = null;
                sample.loading = false;
                sample.failed = true;
                showError(sample, workerError);
            }
            updateControls();
        };
        worker.addEventListener('error', fail);
        worker.addEventListener('messageerror', fail);
        worker.postMessage({ type: 'visibility', visible: hostVisible && !document.hidden });
        return worker;
    })();
    return workerPromise;
}

function persist() {
    vscode.setState({ layer, exposure, zoom, fit, mode });
}

function updateControls() {
    const loaded = Array.from(samples.values()).filter(sample => sample.data);
    const max = Math.max(1, ...loaded.map(sample => sample.data.count));
    if (samples.size && !Array.from(samples.values()).some(sample => sample.loading)) layer = Math.min(layer, max);
    element('layerSlider').max = max;
    element('layerSlider').value = Math.min(layer, max);
    element('layerInput').max = max;
    element('layerInput').value = Math.min(layer, max);
    element('layerTotal').textContent = `/ ${max}`;
    element('layerMinus').disabled = !loaded.length || layer <= 1;
    element('layerPlus').disabled = !loaded.length || layer >= max;
    element('layerSlider').disabled = max <= 1;
    element('layerInput').disabled = max <= 1;
    element('brightnessSlider').value = exposure;
    element('brightnessValue').textContent = `${(2 ** exposure).toFixed(2)}x`;
    element('brightnessMinus').disabled = exposure <= exposureMin;
    element('brightnessPlus').disabled = exposure >= exposureMax;
    element('normalization').value = mode;
    const loading = Array.from(samples.values()).filter(sample => sample.loading).length;
    const failed = Array.from(samples.values()).filter(sample => sample.failed).length;
    const ready = loaded.filter(sample => !sample.loading).length;
    element('status').textContent = `${samples.size} sample${samples.size === 1 ? '' : 's'} | ${ready} ready${loading ? ` | ${loading} loading` : ''}${failed ? ` | ${failed} failed` : ''}`;
}

function scheduleRender() {
    renderVersion++;
    if (frameRequest) return;
    frameRequest = requestAnimationFrame(() => {
        frameRequest = null;
        void renderAll(renderVersion);
    });
}

const orientationTransforms = {
    1: () => [1, 0, 0, 1, 0, 0],
    2: w => [-1, 0, 0, 1, w, 0],
    3: (w, h) => [-1, 0, 0, -1, w, h],
    4: (_w, h) => [1, 0, 0, -1, 0, h],
    5: () => [0, 1, 1, 0, 0, 0],
    6: (_w, h) => [0, 1, -1, 0, h, 0],
    7: (w, h) => [0, -1, -1, 0, h, w],
    8: w => [0, -1, 1, 0, 0, w]
};

async function renderAll(version) {
    updateControls();
    persist();
    const loaded = Array.from(samples.values()).filter(sample => sample.data);
    if (!loaded.length) return;
    try {
        const decoder = await getWorker();
        if (version !== renderVersion) return;
        decoder.postMessage({
            type: 'render', version, layer, exposure, mode,
            sharedRange: mergeRanges(loaded.map(sample => sample.data.range)),
            samples: loaded.map(sample => ({ key: sample.key, range: sample.data.range }))
        });
    } catch (error) {
        for (const sample of loaded) showError(sample, error);
    }
}

function updateFooter(sample) {
    const text = [];
    if (sample.displayRange) text.push(`Range ${number(sample.displayRange.min)} to ${number(sample.displayRange.max)}`);
    if (sample.loading && sample.progress) text.push(`Reading layers ${sample.progress.current} / ${sample.progress.total}`);
    if (sample.loading || mode === 'shared' && Array.from(samples.values()).some(item => item.loading)) text.push('provisional');
    sample.footer.textContent = text.join(' | ');
}

function receiveWorkerMessage(event) {
    const result = event.data;
    const sample = Array.from(samples.values()).find(item => item.key === result.key);
    if (!sample) return;
    if (result.type === 'ready' || result.type === 'loaded') {
        sample.data = { count: result.count, range: result.range };
        if (result.type === 'loaded') sample.loading = false;
        updateControls();
        scheduleRender();
    } else if (result.type === 'progress') {
        sample.progress = result;
        sample.message.textContent = `Reading layers ${result.current} / ${result.total}`;
        updateFooter(sample);
    } else if (result.type === 'loadError') {
        sample.data = null;
        sample.loading = false;
        sample.failed = true;
        showError(sample, new Error(result.error));
        updateControls();
        scheduleRender();
    } else if (result.type === 'renderError' && result.version === renderVersion) {
        showError(sample, new Error(result.error));
    } else if (result.type === 'rendered' && result.version === renderVersion) {
        try {
            const { width, height, orientation } = result;
            sample.canvas.width = orientation >= 5 ? height : width;
            sample.canvas.height = orientation >= 5 ? width : height;
            const ctx = sample.canvas.getContext('2d');
            const image = new ImageData(result.pixels, width, height);
            if (orientation === 1) ctx.putImageData(image, 0, 0);
            else {
                sample.rawCanvas ??= document.createElement('canvas');
                sample.rawCanvas.width = width;
                sample.rawCanvas.height = height;
                sample.rawCanvas.getContext('2d').putImageData(image, 0, 0);
                ctx.setTransform(...orientationTransforms[orientation](width, height));
                ctx.drawImage(sample.rawCanvas, 0, 0);
            }
            sample.canvas.hidden = false;
            sample.message.hidden = true;
            sample.meta.textContent = `${width} x ${height} | ${result.label} | Layer ${result.index + 1} / ${sample.data.count}${layer > sample.data.count ? ' (last)' : ''}`;
            sample.displayRange = result.range;
            updateFooter(sample);
            applyZoom();
        } catch (error) {
            showError(sample, error);
        }
    }
}

function showError(sample, error) {
    sample.canvas.hidden = true;
    sample.message.hidden = false;
    sample.message.className = 'sample-error';
    sample.message.textContent = `Could not display TIFF: ${error.message || error}`;
}

function applyZoom() {
    const visible = Array.from(samples.values()).filter(sample => !sample.canvas.hidden);
    if (fit && visible.length) {
        zoom = Math.min(1, ...visible.map(sample => Math.min(
            (sample.viewport.clientWidth - 24) / sample.canvas.width,
            (sample.viewport.clientHeight - 24) / sample.canvas.height
        )));
        zoom = Math.max(0.001, zoom);
    }
    for (const sample of visible) {
        sample.canvas.style.width = `${Math.max(1, sample.canvas.width * zoom)}px`;
        sample.canvas.style.height = `${Math.max(1, sample.canvas.height * zoom)}px`;
    }
    element('zoomValue').textContent = `${Math.round(zoom * 100)}%`;
    element('fit').setAttribute('aria-pressed', String(fit));
    persist();
}

function setZoom(value, anchor) {
    const previous = zoom;
    fit = false;
    zoom = Math.max(0.02, Math.min(32, value));
    const positions = Array.from(samples.values(), sample => {
        const bounds = sample.viewport.getBoundingClientRect();
        const x = anchor && bounds.left <= anchor.x && anchor.x <= bounds.right ? anchor.x - bounds.left : bounds.width / 2;
        const y = anchor && bounds.top <= anchor.y && anchor.y <= bounds.bottom ? anchor.y - bounds.top : bounds.height / 2;
        const rect = sample.canvas.getBoundingClientRect();
        return { sample, x, y, imageX: (bounds.left + x - rect.left) / previous, imageY: (bounds.top + y - rect.top) / previous };
    });
    applyZoom();
    for (const { sample, x, y, imageX, imageY } of positions) {
        sample.viewport.scrollLeft = imageX * zoom - x;
        sample.viewport.scrollTop = imageY * zoom - y;
    }
}

function createSample(source, primary) {
    const root = document.createElement('section');
    root.className = 'sample';
    root.innerHTML = '<header class="sample-header"><div class="sample-heading"><h2 class="sample-title"></h2><div class="sample-meta"></div></div><button class="remove" title="Remove sample" aria-label="Remove sample"><i data-lucide="x"></i></button></header><div class="viewport"><p class="sample-loading">Loading TIFF...</p><div class="canvas-space"><canvas hidden></canvas></div></div><footer class="sample-footer"></footer>';
    root.querySelector('.sample-title').textContent = source.name;
    root.querySelector('.sample-title').title = source.id;
    const remove = root.querySelector('.remove');
    remove.hidden = primary;
    remove.addEventListener('click', () => vscode.postMessage({ type: 'removeSource', id: source.id }));
    viewer.append(root);
    const sample = {
        ...source, key: String(++sampleSequence), root, loading: true, abort: new AbortController(),
        canvas: root.querySelector('canvas'), viewport: root.querySelector('.viewport'),
        meta: root.querySelector('.sample-meta'), footer: root.querySelector('.sample-footer'),
        message: root.querySelector('.sample-loading')
    };
    resizeObserver.observe(sample.viewport);
    return sample;
}

async function loadSample(sample) {
    try {
        // VS Code's resource service resolves requests from the webview, not from blob workers.
        const [decoder, response] = await Promise.all([
            getWorker(), fetch(sample.url, { signal: sample.abort.signal })
        ]);
        if (!response.ok) throw new Error(`File read failed (${response.status}).`);
        const buffer = await response.arrayBuffer();
        if (samples.get(sample.id) !== sample) return;
        decoder.postMessage({ type: 'open', key: sample.key, buffer }, [buffer]);
    } catch (error) {
        if (samples.get(sample.id) !== sample) return;
        sample.abort.abort();
        sample.loading = false;
        sample.failed = true;
        showError(sample, error);
        scheduleRender();
    }
}

const resizeObserver = new ResizeObserver(() => { if (fit) applyZoom(); });
window.addEventListener('message', event => {
    if (event.data?.type === 'visibility') {
        hostVisible = event.data.visible;
        updateVisibility();
        return;
    }
    if (event.data?.type !== 'sources' || !Array.isArray(event.data.sources)) return;
    const sources = event.data.sources;
    const ids = new Set(sources.map(source => source.id));
    for (const [id, sample] of samples) {
        if (!ids.has(id)) {
            sample.abort.abort();
            worker?.postMessage({ type: 'remove', key: sample.key });
            resizeObserver.unobserve(sample.viewport);
            sample.root.remove();
            samples.delete(id);
        }
    }
    for (const [index, source] of sources.entries()) {
        if (!samples.has(source.id)) {
            const sample = createSample(source, index === 0);
            samples.set(source.id, sample);
            void loadSample(sample);
        }
    }
    createIcons({ icons });
    scheduleRender();
});

function updateVisibility() {
    const visible = hostVisible && !document.hidden;
    worker?.postMessage({ type: 'visibility', visible });
    if (visible) scheduleRender();
}
document.addEventListener('visibilitychange', updateVisibility);

function setLayer(value) {
    if (!Number.isFinite(value)) return;
    layer = Math.max(1, Math.min(Number(element('layerSlider').max), Math.round(value)));
    scheduleRender();
}
function setExposure(value) {
    if (!Number.isFinite(value)) return;
    exposure = Math.max(exposureMin, Math.min(exposureMax, value));
    scheduleRender();
}
element('layerSlider').addEventListener('input', event => setLayer(Number(event.target.value)));
element('layerInput').addEventListener('change', event => setLayer(Number(event.target.value)));
element('layerMinus').addEventListener('click', () => setLayer(layer - 1));
element('layerPlus').addEventListener('click', () => setLayer(layer + 1));
element('brightnessSlider').addEventListener('input', event => setExposure(Number(event.target.value)));
element('brightnessMinus').addEventListener('click', () => setExposure(exposure - 0.25));
element('brightnessPlus').addEventListener('click', () => setExposure(exposure + 0.25));
element('resetBrightness').addEventListener('click', () => setExposure(0));
element('normalization').addEventListener('change', event => { mode = event.target.value; scheduleRender(); });
element('zoomOut').addEventListener('click', () => setZoom(zoom / 1.2));
element('zoomIn').addEventListener('click', () => setZoom(zoom * 1.2));
element('actualSize').addEventListener('click', () => setZoom(1));
element('fit').addEventListener('click', () => { fit = true; applyZoom(); });
viewer.addEventListener('wheel', event => {
    if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
    setZoom(zoom * Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.005), { x: event.clientX, y: event.clientY });
}, { passive: false });
createIcons({ icons });
updateControls();
vscode.postMessage({ type: 'ready' });
