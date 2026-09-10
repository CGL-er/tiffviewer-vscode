import globals from "globals";

export default [{ ignores: ["media/UTIF.js", "media/viewer.bundle.js", "output/**", ".vscode-test/**"] }, {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    languageOptions: {
        globals: {
            ...globals.commonjs,
            ...globals.node,
            ...globals.mocha,
            ...globals.browser,
            acquireVsCodeApi: "readonly",
        },

        ecmaVersion: 2022,
        sourceType: "module",
    },

    rules: {
        "no-const-assign": "warn",
        "no-this-before-super": "warn",
        "no-undef": "warn",
        "no-unreachable": "warn",
        "no-unused-vars": ["warn", { "argsIgnorePattern": "^_" }],
        "constructor-super": "warn",
        "valid-typeof": "warn",
    },
}];
