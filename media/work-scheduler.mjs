export function yieldToEventLoop() {
    // Use the message queue so incoming worker requests can run between scan batches.
    // Timer callbacks are throttled, while scheduler.yield continuations can outrank messages.
    return new Promise(resolve => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
            channel.port1.close();
            channel.port2.close();
            resolve();
        };
        channel.port2.postMessage(null);
    });
}

export function createWorkScheduler() {
    let paused = false;
    let lastYield = performance.now();
    const waiting = new Set();
    return {
        setPaused(value) {
            paused = value;
            if (!paused) for (const resume of Array.from(waiting)) resume();
        },
        async checkpoint(signal) {
            signal?.throwIfAborted();
            if (performance.now() - lastYield >= 12) {
                await yieldToEventLoop();
                lastYield = performance.now();
            }
            if (paused) {
                await new Promise((resolve, reject) => {
                    const cleanup = () => {
                        waiting.delete(resume);
                        signal?.removeEventListener('abort', abort);
                    };
                    const resume = () => { cleanup(); resolve(); };
                    const abort = () => { cleanup(); reject(signal.reason); };
                    waiting.add(resume);
                    signal?.addEventListener('abort', abort, { once: true });
                    if (signal?.aborted) abort();
                });
            }
            signal?.throwIfAborted();
        }
    };
}
