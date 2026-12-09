const assert = require('node:assert/strict');
const { test } = require('node:test');

test('TIFF LZW reads the full 12-bit dictionary and resets at a clear code', async () => {
    const { decodeTiffLzw } = await import('../../media/tiff-lzw.mjs');
    let bits = '100000000'; // Clear code.
    const expected = [];
    for (let i = 0; i < 3839; i++) {
        const value = i % 256;
        const width = i < 254 ? 9 : i < 766 ? 10 : i < 1790 ? 11 : 12;
        bits += value.toString(2).padStart(width, '0');
        expected.push(value);
    }
    // The last dictionary entry is the two-byte string from literals 3837 and 3838.
    bits += '111111111111' + '000100000000' + '001010101' + '100000001';
    expected.push(3837 % 256, 3838 % 256, 85);
    const input = Uint8Array.from(bits.match(/.{1,8}/g), byte => parseInt(byte.padEnd(8, '0'), 2));
    assert.deepEqual(new Uint8Array(decodeTiffLzw(input.buffer, expected.length)), Uint8Array.from(expected));
    assert.throws(() => decodeTiffLzw(input.buffer, expected.length - 1), /exceeds the strip or tile size/);
});
