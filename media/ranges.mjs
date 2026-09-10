export function mergeRanges(ranges) {
    let min = Infinity;
    let max = -Infinity;
    for (const range of ranges) {
        if (range && Number.isFinite(range.min) && Number.isFinite(range.max)) {
            min = Math.min(min, range.min);
            max = Math.max(max, range.max);
        }
    }
    return min <= max ? { min, max } : null;
}
