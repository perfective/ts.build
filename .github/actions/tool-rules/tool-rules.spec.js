import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeIo } from '../lib/testing.js';
import { toolRules, toolRulesAction } from './tool-rules.js';

const valid = {
    scripts: ' lint  dist\ntest:build ',
    extra: '',
    domains: 'github.com prettier.io',
    model: 'claude-opus-5-5',
};

describe('toolRules', () => {
    it('builds the npm run and WebFetch rules and the verification sentence', () => {
        assert.deepEqual(toolRules(valid), {
            model: 'claude-opus-5-5',
            rules: [
                '"Bash(npm run lint)"',
                '"Bash(npm run dist)"',
                '"Bash(npm run test:build)"',
                '"WebFetch(domain:github.com)"',
                '"WebFetch(domain:prettier.io)"',
            ],
            verify: 'Verify with `npm run lint`, `npm run dist`, `npm run test:build`.',
        });
    });

    it('adds the extra rules and skips empty lines', () => {
        const { rules } = toolRules({
            ...valid,
            domains: '',
            extra: '"Bash(npm test)"\n\n"Read"\n"mcp__server__tool_name"',
        });

        assert.deepEqual(rules.slice(3), ['"Bash(npm test)"', '"Read"', '"mcp__server__tool_name"']);
    });

    it('accepts a 1M context model', () => {
        assert.equal(toolRules({ ...valid, model: 'claude-opus-5-5[1m]' }).model, 'claude-opus-5-5[1m]');
    });

    it('rejects a model, a script, or a domain that could become another argument', () => {
        assert.throws(() => toolRules({ ...valid, model: 'opus --dangerously-skip-permissions' }), {
            message: 'Bad model: opus --dangerously-skip-permissions',
        });
        assert.throws(() => toolRules({ ...valid, model: '' }), { message: 'Bad model: ' });
        assert.throws(() => toolRules({ ...valid, scripts: 'lint *' }), { message: 'Bad script name: *' });
        assert.throws(() => toolRules({ ...valid, scripts: 'Lint' }), { message: 'Bad script name: Lint' });
        assert.throws(() => toolRules({ ...valid, domains: 'evil.com/x' }), { message: 'Bad domain: evil.com/x' });
    });

    it('splits the scripts and the domains on space, tab, and newline only, as Bash did', () => {
        assert.deepEqual(toolRules({ ...valid, scripts: 'lint\tdist', domains: '' }).rules, [
            '"Bash(npm run lint)"',
            '"Bash(npm run dist)"',
        ]);
        assert.throws(() => toolRules({ ...valid, scripts: 'lint\r\ntest' }), { message: 'Bad script name: lint\r' });
        assert.throws(() => toolRules({ ...valid, domains: 'github.com\r\n' }), {
            message: 'Bad domain: github.com\r',
        });
        assert.throws(() => toolRules({ ...valid, scripts: 'lint\u00a0dist' }), {
            message: 'Bad script name: lint\u00a0dist',
        });
    });

    it('requires a verification script', () => {
        assert.throws(() => toolRules({ ...valid, scripts: ' \n ' }), { message: 'verify-scripts is empty.' });
    });

    it('rejects an extra rule that is not one quoted rule', () => {
        for (const line of ['Bash(rm -rf /)', '"Bash(a" "Bash(b)"', ' "Read"', '"mcp__server"', '"Bash(say "hi")"']) {
            assert.throws(() => toolRules({ ...valid, extra: line }), { message: `Bad tool rule: ${line}` });
        }
    });
});

describe('toolRulesAction', () => {
    it('sets the outputs', async () => {
        const io = fakeIo({
            'verify-scripts': 'lint dist',
            'extra-allowed-tools': '"Read"',
            'webfetch-domains': '',
            'model': 'claude-opus-5-5',
        });

        await toolRulesAction(io);

        assert.deepEqual(io.outputs, {
            model: 'claude-opus-5-5',
            rules: '"Bash(npm run lint)"\n"Bash(npm run dist)"\n"Read"',
            verify: 'Verify with `npm run lint`, `npm run dist`.',
        });
        assert.deepEqual(io.lines, ['Verification: Verify with `npm run lint`, `npm run dist`.']);
    });

    it('checks each input with the whitespace around it, as the shell did', async () => {
        const inputs = { 'verify-scripts': ' lint ', 'webfetch-domains': ' github.com\n' };
        await assert.rejects(toolRulesAction(fakeIo({ ...inputs, model: 'claude-opus-5-5 ' })), {
            message: 'Bad model: claude-opus-5-5 ',
        });
        await assert.rejects(toolRulesAction(fakeIo({ ...inputs, 'model': 'm', 'extra-allowed-tools': '  "Read"' })), {
            message: 'Bad tool rule:   "Read"',
        });
        await assert.rejects(toolRulesAction(fakeIo({ ...inputs, 'model': 'm', 'extra-allowed-tools': '"Read" ' })), {
            message: 'Bad tool rule: "Read" ',
        });

        await assert.rejects(toolRulesAction(fakeIo({ ...inputs, 'model': 'm', 'verify-scripts': 'lint\r\ntest' })), {
            message: 'Bad script name: lint\r',
        });
        await assert.rejects(toolRulesAction(fakeIo({ ...inputs, 'model': 'm', 'webfetch-domains': 'github.com\r' })), {
            message: 'Bad domain: github.com\r',
        });

        // A block scalar ends with a new line: the empty last line is skipped, as `read` skipped it.
        const io = fakeIo({ ...inputs, 'model': 'm', 'extra-allowed-tools': '"Read"\n"Glob"\n' });
        await toolRulesAction(io);
        assert.equal(io.outputs.rules, '"Bash(npm run lint)"\n"WebFetch(domain:github.com)"\n"Read"\n"Glob"');
    });
});
