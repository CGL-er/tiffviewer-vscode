import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'test/extension.test.js',
    ...(process.env.TIFFVIEWER_VSCODE_PATH ? { useInstallation: { fromPath: process.env.TIFFVIEWER_VSCODE_PATH } } : {}),
    launchArgs: ['--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'],
    mocha: { timeout: 15000 },
});
