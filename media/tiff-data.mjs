import { fromArrayBuffer, getDecoder } from 'geotiff';
import UTIF from './UTIF.js';
import { decodeTiffLzw } from './tiff-lzw.mjs';
import { createWorkScheduler, yieldToEventLoop } from './work-scheduler.mjs';
import { mergeRanges } from './ranges.mjs';
export { mergeRanges } from './ranges.mjs';

const nativeLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const clamp = value => Math.max(0, Math.min(1, value));
const valid = (value, noData) => Number.isFinite(value) && value !== noData;
const pixelBatchSize = 65536;

export function typeRange(bits, format) {
    if (format === 3) return { min: 0, max: 1 };
    if (format === 2) return { min: -(2 ** (bits - 1)), max: 2 ** (bits - 1) - 1 };
    return { min: 0, max: 2 ** bits - 1 };
}

function getMetadata(image) {
    const directory = image.getFileDirectory();
    // TIFF defaults BitsPerSample to 1; GeoTIFF's raster reader requires it explicitly.
    if (!directory.hasTag('BitsPerSample')) directory.actualizedFields.set(258, new Uint16Array(image.getSamplesPerPixel()).fill(1));
    const tag = (name, fallback) => directory.getValue(name) ?? fallback;
    const bits = Array.from(tag('BitsPerSample', [1]));
    const formats = Array.from(tag('SampleFormat', bits.map(() => 1)));
    const photometric = tag('PhotometricInterpretation', 1);
    const samples = image.getSamplesPerPixel();
    if (bits.some(bit => bit !== bits[0]) || formats.some(format => format !== formats[0])) {
        throw new Error('Mixed bit depths or numeric types within one pixel are not supported.');
    }
    const supported = formats[0] === 1 ? [1, 2, 4, 8, 12, 16, 32]
        : formats[0] === 2 ? [8, 16, 32] : formats[0] === 3 ? [16, 32, 64] : [];
    if (!supported.includes(bits[0])) throw new Error(`Unsupported TIFF sample type: ${bits[0]}-bit, SampleFormat=${formats[0]}.`);
    const compression = tag('Compression', 1);
    const legacyCompression = [2, 3, 4, 6].includes(compression);
    if (tag('FillOrder', 1) !== 1 && !legacyCompression) throw new Error('TIFF FillOrder=2 is not supported for this compression. Convert to FillOrder=1 first.');
    if (legacyCompression && (formats[0] !== 1 || ![1, 8].includes(bits[0]))) throw new Error('Legacy TIFF compression requires 1-bit or unsigned 8-bit samples.');
    const predictor = tag('Predictor', 1);
    if (![1, 2, 3].includes(predictor)) throw new Error(`Unsupported TIFF predictor: ${predictor}.`);
    if (predictor === 3 && formats[0] !== 3) throw new Error('Floating-point predictor requires floating-point samples.');
    const swapPredictorBytes = predictor === 2 && bits[0] > 8 && image.littleEndian !== nativeLittleEndian;
    let pool;
    if (compression === 5 || swapPredictorBytes) {
        pool = {
            bindParameters(compression, parameters) {
                const channelsPerBlock = parameters.planarConfiguration === 2 ? 1 : samples;
                const rowBytes = Math.ceil(image.getTileWidth() * channelsPerBlock * bits[0] / 8);
                const maxBlockBytes = rowBytes * image.getTileHeight();
                const pending = getDecoder(compression, parameters).then(decoder => {
                    const decodeBlock = decoder.decodeBlock.bind(decoder);
                    decoder.decodeBlock = async buffer => {
                        const block = compression === 5
                            ? decodeTiffLzw(buffer, maxBlockBytes)
                            : await decodeBlock(buffer);
                        if (!swapPredictorBytes) return block;
                        // GeoTIFF applies horizontal prediction using native-endian typed arrays.
                        const bytes = new Uint8Array(block);
                        const size = bits[0] / 8;
                        for (let offset = 0; offset < bytes.length; offset += size) {
                            for (let j = 0; j < size / 2; j++) {
                                const value = bytes[offset + j];
                                bytes[offset + j] = bytes[offset + size - j - 1];
                                bytes[offset + size - j - 1] = value;
                            }
                        }
                        return block;
                    };
                    return decoder;
                });
                return { decode: async buffer => (await pending).decode(buffer) };
            }
        };
    }
    if (swapPredictorBytes || bits[0] % 8 !== 0 || predictor === 3) image.littleEndian = nativeLittleEndian;
    const gray = photometric === 0 || photometric === 1;
    const colorChannels = gray ? 1 : photometric === 5 ? 4 : 3;
    const extra = Array.from(tag('ExtraSamples', []));
    const alphaOffset = extra.findIndex(value => value === 1 || value === 2);
    const alphaIndex = alphaOffset < 0 ? -1 : colorChannels + alphaOffset;
    if ((gray && samples !== 1 && !(samples === 2 && alphaIndex === 1)) ||
        (photometric === 2 && samples !== 3 && !(samples === 4 && alphaIndex === 3))) {
        throw new Error(`Unsupported channel layout (${samples} channels). Export grayscale or RGB/RGBA TIFF.`);
    }
    if (![0, 1, 2, 3, 5, 6, 8].includes(photometric)) throw new Error(`Unsupported TIFF photometric interpretation: ${photometric}.`);
    if ([5, 6, 8].includes(photometric) && (bits[0] !== 8 || formats[0] !== 1)) {
        throw new Error('CMYK, YCbCr and CIELab images currently require unsigned 8-bit samples.');
    }
    if (photometric === 6 && Array.from(tag('YCbCrSubSampling', [2, 2])).some(value => value !== 1) && tag('Compression', 1) !== 7) {
        throw new Error('Subsampled YCbCr requires JPEG compression.');
    }
    const orientation = tag('Orientation', 1);
    if (orientation < 1 || orientation > 8) throw new Error('Invalid TIFF orientation.');
    return {
        width: image.getWidth(), height: image.getHeight(), bits: bits[0], format: formats[0],
        gray, photometric, alphaIndex, associatedAlpha: extra[alphaOffset] === 1,
        orientation, noData: image.getGDALNoData(), pool, legacyCompression,
        label: `${bits[0]}-bit ${['', 'uint', 'int', 'float'][formats[0]]} ${gray ? 'gray' : 'color'}`
    };
}

async function decodeFrame(image, meta, signal, checkpoint) {
    const converted = !meta.gray && meta.photometric !== 2;
    const channels = meta.legacy ? meta.legacy() : converted ? await image.readRGB({ interleave: false, signal, pool: meta.pool })
        : await image.readRasters({ interleave: false, signal, pool: meta.pool });
    const alpha = meta.alphaIndex < 0 || converted ? null : channels[meta.alphaIndex];
    const color = channels.slice(0, meta.gray ? 1 : 3);
    const alphaMax = typeRange(meta.bits, meta.format).max;
    let min = Infinity;
    let max = -Infinity;
    for (const channel of color) {
        for (let start = 0; start < channel.length; start += pixelBatchSize) {
            await checkpoint(signal);
            const end = Math.min(channel.length, start + pixelBatchSize);
            for (let i = start; i < end; i++) {
                let value = channel[i];
                if (valid(value, meta.noData) && (!alpha || Number.isFinite(alpha[i]) && alpha[i] > 0)) {
                    if (alpha && meta.associatedAlpha) value /= clamp(alpha[i] / alphaMax);
                    if (!Number.isFinite(value)) continue;
                    min = Math.min(min, value);
                    max = Math.max(max, value);
                }
            }
        }
    }
    return { ...meta, channels: color, alpha, converted, range: min <= max ? { min, max } : null };
}

export async function openTiff(buffer, {
    signal, onProgress = () => {}, onReady = () => {},
    checkpoint = createWorkScheduler().checkpoint
} = {}) {
    await checkpoint(signal);
    const tiff = await fromArrayBuffer(buffer);
    const count = await tiff.getImageCount();
    const frames = [];
    const cache = new Map();
    const pendingFrames = new Map();
    let legacyIfds;
    for (let i = 0; i < count; i++) {
        await checkpoint(signal);
        const image = await tiff.getImage(i);
        // Reduced-resolution overviews and transparency masks are not stack layers.
        if ((image.getFileDirectory().getValue('NewSubfileType') ?? 0) & 5) continue;
        const meta = getMetadata(image);
        if (meta.legacyCompression) {
            legacyIfds ??= UTIF.decode(buffer);
            const ifd = legacyIfds[i];
            meta.legacy = () => {
                UTIF.decodeImage(buffer, ifd, legacyIfds);
                if (!ifd.data) throw new Error('Legacy TIFF decompression failed.');
                const count = meta.width * meta.height;
                let channels;
                if (meta.gray && meta.bits === 1) {
                    const gray = new Uint8Array(count);
                    const rowBytes = Math.ceil(meta.width / 8);
                    for (let y = 0; y < meta.height; y++) {
                        for (let x = 0; x < meta.width; x++) gray[y * meta.width + x] = (ifd.data[y * rowBytes + (x >> 3)] >> (7 - x % 8)) & 1;
                    }
                    channels = [gray];
                } else {
                    const rgba = UTIF.toRGBA8(ifd);
                    channels = Array.from({ length: meta.gray ? 1 : 3 }, () => new Uint8Array(count));
                    for (let j = 0; j < count; j++) {
                        for (let c = 0; c < channels.length; c++) channels[c][j] = rgba[j * 4 + c];
                    }
                    if (meta.photometric === 0) for (let j = 0; j < count; j++) channels[0][j] = 255 - channels[0][j];
                }
                delete ifd.data;
                return channels;
            };
        }
        if (!Number.isSafeInteger(meta.width * meta.height) || meta.width <= 0 || meta.height <= 0) throw new Error('Invalid TIFF dimensions.');
        frames.push({ image, meta, range: null });
    }
    if (!frames.length) throw new Error('No image layers found in this TIFF.');
    async function readFrame(index) {
        await checkpoint(signal);
        if (cache.has(index)) return cache.get(index);
        if (!pendingFrames.has(index)) {
            const descriptor = frames[index];
            if (!descriptor) throw new RangeError('Invalid TIFF layer index.');
            const pending = decodeFrame(descriptor.image, descriptor.meta, signal, checkpoint).then(frame => {
                signal?.throwIfAborted();
                descriptor.range = frame.range;
                return frame;
            }).finally(() => pendingFrames.delete(index));
            pendingFrames.set(index, pending);
        }
        return pendingFrames.get(index);
    }

    const stack = {
        frames,
        range: null,
        complete: false,
        async getFrame(index) {
            const frame = await readFrame(index);
            cache.delete(index);
            cache.set(index, frame);
            while (cache.size > 3) cache.delete(cache.keys().next().value);
            return frame;
        }
    };
    const first = await stack.getFrame(0);
    stack.range = first.gray ? first.range : null;
    onReady(stack);
    onProgress(1, frames.length);
    await yieldToEventLoop();
    for (let index = 1; index < frames.length; index++) {
        await readFrame(index);
        onProgress(index + 1, frames.length);
    }
    signal?.throwIfAborted();
    stack.range = mergeRanges(frames.filter(frame => frame.meta.gray).map(frame => frame.range));
    stack.complete = true;
    return stack;
}

export function displayRange(frame, stackRange, sharedRange, mode) {
    const raw = frame.converted ? { min: 0, max: 255 } : typeRange(frame.bits, frame.format);
    if (!frame.gray || mode === 'raw') return raw;
    const selected = mode === 'shared' ? sharedRange : stackRange;
    if (!selected) return raw;
    if (selected.min === selected.max) {
        if (frame.format === 3 && (selected.min < 0 || selected.max > 1)) {
            return { min: Math.min(0, selected.min), max: Math.max(0, selected.max) };
        }
        return raw;
    }
    return selected;
}

function renderPixelRange(frame, range, exposure, rgba, start, end) {
    const gain = 2 ** exposure;
    const span = range.max - range.min;
    const alphaMax = typeRange(frame.bits, frame.format).max;
    for (let i = start; i < end; i++) {
        const alpha = frame.alpha ? clamp(frame.alpha[i] / alphaMax) : 1;
        if (!Number.isFinite(alpha) || alpha <= 0 || frame.channels.some(channel => !valid(channel[i], frame.noData))) continue;
        for (let channel = 0; channel < 3; channel++) {
            let value = frame.channels[frame.gray ? 0 : channel][i];
            if (frame.associatedAlpha) value /= alpha;
            // Scale before subtracting if the floating-point range overflows.
            let normalized = Number.isFinite(span) ? (value - range.min) / (span || 1)
                : (value / 2 - range.min / 2) / (range.max / 2 - range.min / 2);
            if (frame.photometric === 0) normalized = 1 - normalized;
            rgba[i * 4 + channel] = clamp(clamp(normalized) * gain) * 255;
        }
        rgba[i * 4 + 3] = alpha * 255;
    }
}

export function renderPixels(frame, range, exposure = 0) {
    const rgba = new Uint8ClampedArray(frame.width * frame.height * 4);
    renderPixelRange(frame, range, exposure, rgba, 0, frame.width * frame.height);
    return rgba;
}

export async function renderPixelsAsync(frame, range, exposure = 0, {
    signal, checkpoint = createWorkScheduler().checkpoint
} = {}) {
    await checkpoint(signal);
    const count = frame.width * frame.height;
    const rgba = new Uint8ClampedArray(count * 4);
    for (let start = 0; start < count; start += pixelBatchSize) {
        await checkpoint(signal);
        renderPixelRange(frame, range, exposure, rgba, start, Math.min(count, start + pixelBatchSize));
    }
    signal?.throwIfAborted();
    return rgba;
}

export function layerIndex(layer, count) {
    return Math.max(0, Math.min(count - 1, Math.round(layer) - 1));
}
