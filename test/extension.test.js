const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');
const fixture = name => vscode.Uri.file(path.join(__dirname, 'fixtures', name));

suite('TIFF editor integration', () => {
    suiteTeardown(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

    test('ordinary file open selects the TIFF custom editor', async () => {
        await vscode.commands.executeCommand('vscode.open', fixture('stack.tif'));
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        assert.ok(tab.input instanceof vscode.TabInputCustom);
        assert.equal(tab.input.viewType, 'tiffviewer.viewer');
    });

    test('commands are registered and adding comparisons keeps the existing editor', async () => {
        const commands = await vscode.commands.getCommands(true);
        for (const command of ['tiffviewer.openTiff', 'tiffviewer.addToComparison', 'tiffviewer.openInNewWindow']) assert.ok(commands.includes(command));
        await vscode.commands.executeCommand('tiffviewer.openTiff', fixture('stack.tif'));
        const before = vscode.window.tabGroups.all.flatMap(group => group.tabs).length;
        await vscode.commands.executeCommand('tiffviewer.addToComparison', fixture('short-stack.tif'), [fixture('short-stack.tif'), fixture('rgb16.tif')]);
        assert.equal(vscode.window.tabGroups.all.flatMap(group => group.tabs).length, before);
        assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.viewType, 'tiffviewer.viewer');
    });

    test('new window command opens a separate viewer and preserves original', async () => {
        await vscode.commands.executeCommand('tiffviewer.openTiff', fixture('stack.tif'));
        const groupCount = vscode.window.tabGroups.all.length;
        await vscode.commands.executeCommand('tiffviewer.openInNewWindow', fixture('short-stack.tif'));
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs);
        assert.ok(tabs.some(tab => tab.input instanceof vscode.TabInputCustom && tab.input.uri.path.endsWith('/stack.tif')));
        assert.ok(tabs.some(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('tiffviewer.independent')));
        assert.ok(vscode.window.tabGroups.all.length > groupCount);
    });
});
