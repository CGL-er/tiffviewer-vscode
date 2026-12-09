const clearCode = 256;
const endCode = 257;
const firstEntry = 258;
const dictionarySize = 4096;

export function decodeTiffLzw(buffer, maxBytes) {
    const input = new Uint8Array(buffer);
    const output = new Uint8Array(maxBytes);
    const prefixes = new Uint16Array(dictionarySize);
    const suffixes = new Uint8Array(dictionarySize);
    const reversed = new Uint8Array(dictionarySize);
    let bitOffset = 0;
    let written = 0;
    let width = 9;
    let nextEntry = firstEntry;
    let previous = -1;

    while (bitOffset + width <= input.length * 8) {
        const byteOffset = Math.floor(bitOffset / 8);
        const bits = (input[byteOffset] << 16) | (input[byteOffset + 1] << 8) | input[byteOffset + 2];
        const code = (bits >>> (24 - bitOffset % 8 - width)) & ((1 << width) - 1);
        bitOffset += width;

        if (code === endCode) return (written === maxBytes ? output : output.slice(0, written)).buffer;
        if (code === clearCode) {
            width = 9;
            nextEntry = firstEntry;
            previous = -1;
            continue;
        }
        if (code > nextEntry || (previous < 0 && code >= clearCode)) {
            throw new Error('Invalid TIFF LZW dictionary code.');
        }

        // A reference to the entry being defined expands to the preceding string
        // followed by its first byte.
        const repeatFirst = code === nextEntry;
        let entry = repeatFirst ? previous : code;
        let length = 0;
        while (entry >= firstEntry) {
            reversed[length++] = suffixes[entry];
            entry = prefixes[entry];
        }
        const firstByte = entry;
        reversed[length++] = firstByte;
        if (written + length + Number(repeatFirst) > maxBytes) {
            throw new Error('TIFF LZW output exceeds the strip or tile size.');
        }
        while (length > 0) output[written++] = reversed[--length];
        if (repeatFirst) output[written++] = firstByte;

        if (previous >= 0 && nextEntry < dictionarySize) {
            prefixes[nextEntry] = previous;
            suffixes[nextEntry++] = firstByte;
            // TIFF uses early code-width changes.
            if (width < 12 && nextEntry === (1 << width) - 1) width++;
        }
        previous = code;
    }
    // Some writers omit EOI when the last code completes the block.
    if (written === maxBytes) return output.buffer;
    throw new Error('Truncated TIFF LZW strip or tile.');
}
