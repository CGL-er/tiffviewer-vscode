const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const port = Number(process.argv[2] || 4175);
const host = `http://127.0.0.1:${port}`;
const boot = `let state; let sources = ['preview-a', 'preview-b', 'preview-c'].map(name => ({ id: name, name: name + '.tif', url: '/test/fixtures/' + name + '.tif' }));
window.acquireVsCodeApi = () => ({ getState: () => state, setState: value => { state = value; }, postMessage: message => {
    if (message.type === 'removeSource') sources = sources.filter(source => source.id !== message.id);
    if (message.type === 'ready' || message.type === 'removeSource') setTimeout(() => window.postMessage({ type: 'sources', sources }, '*'), 0);
} });`;
http.createServer(async (request, response) => {
    try {
        const url = new URL(request.url, host);
        if (url.pathname === '/') {
            let html = await fs.readFile(path.join(root, 'media', 'webview.html'), 'utf8');
            const values = { cspSource: host, nonce: 'preview', styleUri: '/media/viewer.css', scriptUri: '/media/viewer.bundle.js', workerUri: '/media/tiff-worker.bundle.js' };
            html = html.replace(/\$\{(\w+)\}/g, (_, key) => values[key]);
            html = html.replace('<script nonce=', '<script nonce="preview" src="/boot.js"></script><script nonce=');
            response.setHeader('Content-Type', 'text/html');
            response.end(html);
        } else if (url.pathname === '/boot.js') {
            response.setHeader('Content-Type', 'text/javascript');
            response.end(boot);
        } else if (/^\/(media\/(viewer\.css|(?:viewer|tiff-worker)\.bundle\.js)|test\/fixtures\/[\w-]+\.tif|output\/playwright\/(?:baseline-data\.js|performance-stack\.tif))$/.test(url.pathname)) {
            response.setHeader('Content-Type', url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.js') ? 'text/javascript' : 'image/tiff');
            response.end(await fs.readFile(path.join(root, url.pathname)));
        } else {
            response.writeHead(404).end();
        }
    } catch (error) {
        response.writeHead(500).end(error.message);
    }
}).listen(port, '127.0.0.1', () => console.log(host));
