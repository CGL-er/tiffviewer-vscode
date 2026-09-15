const { parentPort } = require('node:worker_threads');
globalThis.self = {
    postMessage: (message, transfer) => parentPort.postMessage(message, transfer),
    addEventListener: (_type, handler) => parentPort.on('message', data => handler({ data }))
};
require('../media/tiff-worker.bundle.js');
