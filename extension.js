const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { randomBytes } = require('crypto');

const VIEW_TYPE = 'tiffviewer.viewer';
const isTiff = uri => uri instanceof vscode.Uri && /\.tiff?$/i.test(uri.path);

function activate(context) {
    const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
    const viewers = new Set();
    let lastActive;

    function updateContext() {
        return vscode.commands.executeCommand('setContext', 'tiffviewer.hasViewer', viewers.size > 0);
    }

    async function selectFile(uri) {
        if (isTiff(uri)) return uri;
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        if (isTiff(input?.uri)) return input.uri;
        const selected = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { TIFF: ['tif', 'tiff', 'TIF', 'TIFF'] }
        });
        return selected?.[0];
    }

    function attachViewer(panel, uri) {
        const viewer = { panel, files: new Map([[uri.toString(), uri]]), ready: false };
        viewers.add(viewer);
        if (panel.active || !lastActive) lastActive = viewer;
        void updateContext();

        function syncFiles() {
            panel.webview.options = {
                enableScripts: true,
                localResourceRoots: [mediaRoot, ...Array.from(viewer.files.values(), file => vscode.Uri.joinPath(file, '..'))]
            };
            if (viewer.ready) {
                void panel.webview.postMessage({
                    type: 'sources',
                    sources: Array.from(viewer.files, ([id, file]) => ({
                        id,
                        name: path.posix.basename(file.path),
                        url: panel.webview.asWebviewUri(file).toString()
                    }))
                });
            }
        }

        viewer.add = files => {
            for (const file of files) viewer.files.set(file.toString(), file);
            syncFiles();
            panel.reveal(undefined, false);
            lastActive = viewer;
        };
        syncFiles();
        const listeners = [
            panel.onDidChangeViewState(() => {
                if (panel.active) lastActive = viewer;
                if (viewer.ready) void panel.webview.postMessage({ type: 'visibility', visible: panel.visible });
            }),
            panel.webview.onDidReceiveMessage(message => {
                if (message?.type === 'ready') {
                    viewer.ready = true;
                    void panel.webview.postMessage({ type: 'visibility', visible: panel.visible });
                    syncFiles();
                } else if (message?.type === 'removeSource' && message.id !== uri.toString()) {
                    viewer.files.delete(message.id);
                    syncFiles();
                }
            })
        ];
        panel.onDidDispose(() => {
            listeners.forEach(listener => listener.dispose());
            viewers.delete(viewer);
            if (lastActive === viewer) lastActive = Array.from(viewers).at(-1);
            void updateContext();
        });
        panel.webview.html = getWebviewContent(panel.webview, mediaRoot);
        return viewer;
    }

    const provider = {
        openCustomDocument: uri => ({ uri, dispose() {} }),
        resolveCustomEditor: (document, panel) => { attachViewer(panel, document.uri); }
    };
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
            supportsMultipleEditorsPerDocument: true,
            webviewOptions: { retainContextWhenHidden: true }
        }),
        vscode.commands.registerCommand('tiffviewer.openTiff', async uri => {
            const file = await selectFile(uri);
            if (file) await vscode.commands.executeCommand('vscode.openWith', file, VIEW_TYPE, { preview: false });
        }),
        vscode.commands.registerCommand('tiffviewer.addToComparison', async (uri, selectedUris) => {
            const target = lastActive;
            if (!target) {
                await vscode.window.showInformationMessage('Open a TIFF image before adding a comparison.');
                return;
            }
            const file = await selectFile(uri);
            const files = Array.isArray(selectedUris) && selectedUris.length ? selectedUris.filter(isTiff) : [file].filter(isTiff);
            if (viewers.has(target) && files.length) target.add(files);
        }),
        vscode.commands.registerCommand('tiffviewer.openInNewWindow', async uri => {
            const file = await selectFile(uri);
            if (!file) return;
            // A separate panel keeps the original comparison and the new window independent.
            const panel = vscode.window.createWebviewPanel('tiffviewer.independent', path.posix.basename(file.path),
                vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
            attachViewer(panel, file);
            try {
                await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
            } catch (error) {
                await vscode.window.showErrorMessage(`Could not move the TIFF viewer to a new window: ${error.message}`);
            }
        }),
        { dispose: () => { for (const viewer of viewers) viewer.panel.dispose(); } }
    );
    void updateContext();
}

function getWebviewContent(webview, mediaRoot) {
    const values = {
        cspSource: webview.cspSource,
        nonce: randomBytes(18).toString('base64'),
        styleUri: webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'viewer.css')).toString(),
        scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'viewer.bundle.js')).toString(),
        workerUri: webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'tiff-worker.bundle.js')).toString()
    };
    return fs.readFileSync(path.join(__dirname, 'media', 'webview.html'), 'utf8')
        .replace(/\$\{(\w+)\}/g, (_, key) => values[key] ?? '');
}

module.exports = { activate, deactivate() {} };
