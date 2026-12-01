import { describe, expect, it } from 'vitest';

import { parsePrompt } from '../prompts';
import { grantAllows, grantPlace, isPersistentGrant, isTellChoice, promptCommand, trayAnswers, trayModel, trayNotice, trayTitle } from './prompt-tray';

const CLAUDE_BASH = [
    '╭──────────────────────────────────────────────────────────╮',
    '│ Bash command                                             │',
    '│                                                          │',
    '│   node --test test/grazing.test.js                       │',
    '│   Run the grazing maths tests                            │',
    '│                                                          │',
    '│ Do you want to proceed?                                  │',
    '│ ❯ 1. Yes                                                 │',
    "│   2. Yes, and don't ask again for node --test commands   │",
    '│   3. No, and tell Claude what to do differently (esc)    │',
    '╰──────────────────────────────────────────────────────────╯'
].join('\n');

/**
 * Claude Code 2.1.333's Bash prompt, as a pane captured it on the owner's Mac (device round 3,
 * 2026-12-01): a tip and the description above the command, the command between dashed fences
 * and under a left bar, a note, and four answers, the grant with a curly apostrophe and a colon.
 */
const CLAUDE_BASH_2_1 = [
    '──────────────────────────────────────────────────────────────────────────────',
    ' Bash command',
    ' Tip: auto mode handles these prompts for you \u2014 choose "switch to auto mode" below',
    ' Inspect project files and run tests',
    '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    ' │ ls && cat package.json && cat src/price.js; npm test 2>&1 | tail -40',
    '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    ' This command requires approval',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don\u2019t ask again for: npm test *',
    '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
    '   4. No',
    '',
    ' Esc to cancel · Tab to amend'
].join('\n');

describe('the tray title and command', () => {
    it('reads Claude Code’s Bash prompt as "Run this command?" with the command, not its description', () => {
        const prompt = parsePrompt(CLAUDE_BASH);
        if (prompt === null) throw new Error('no prompt');
        const model = trayModel(prompt, 'paddock-api');
        expect(model.title).toBe('Run this command?');
        expect(model.command).toBe('node --test test/grazing.test.js');
        expect(model.answers.map((answer) => answer.choice.label)).toEqual([
            'Yes',
            "Yes, and don't ask again for node --test commands",
            'No, and tell Claude what to do differently'
        ]);
    });

    it('keeps every line of a command that wrapped, dropping only the description', () => {
        expect(promptCommand(['Bash command', 'npm run build &&', 'npm test', 'Build, then test', 'Do you want to proceed?'].join('\n'))).toBe('npm run build &&\nnpm test');
        expect(promptCommand(['Bash command', 'ls', 'Do you want to proceed?'].join('\n'))).toBe('ls');
        expect(promptCommand('Bash(npm test --watch)\nDo you want to proceed?')).toBe('npm test --watch');
        // Codex prints the command after a `$`.
        expect(promptCommand('Would you like to run the following command?\n$ terraform apply')).toBe('terraform apply');
        expect(trayTitle('Would you like to run the following command?\n$ terraform apply')).toBe('Run this command?');
    });

    it('keeps a long command whole, with its header, and drops only a real description and the rule note', () => {
        const box = (body: readonly string[]): string =>
            [`╭${'─'.repeat(50)}╮`, ...body.map((line) => `│ ${line.padEnd(49)}│`), '│ Do you want to proceed?'.padEnd(51) + '│', '│ ❯ 1. Yes'.padEnd(51) + '│', '│   2. No'.padEnd(51) + '│', `╰${'─'.repeat(50)}╯`].join('\n');
        const loop = ['Bash command', '', '  for f in test/*.js; do', '    echo $f', '    node --test $f', '  done', '  cat <<EOF', '  ok', '  EOF', '  Run each test file on its own', ''];
        const prompt = parsePrompt(box(loop));
        if (prompt === null) throw new Error('no prompt');
        expect(trayTitle(prompt.question)).toBe('Run this command?');
        expect(promptCommand(prompt.question)).toBe(['for f in test/*.js; do', 'echo $f', 'node --test $f', 'done', 'cat <<EOF', 'ok', 'EOF'].join('\n'));
        // No description: the last line is the command's own (a heredoc's EOF).
        expect(promptCommand(['Bash command', 'cat <<EOF', 'hi', 'EOF', 'Do you want to proceed?'].join('\n'))).toBe('cat <<EOF\nhi\nEOF');
        expect(promptCommand(['Bash command', 'npm test', 'Permission rule Bash(npm:*) requires confirmation', 'Do you want to proceed?'].join('\n'))).toBe('npm test');
        // An unknown first line is never turned into the title.
        expect(trayTitle('echo $f\nDo you want to proceed?')).toBe('Do you want to proceed?');
    });

    it('uses the screen’s own question, or the header when the question says nothing', () => {
        expect(trayTitle('Do you want to make this edit to grazing.js?')).toBe('Do you want to make this edit to grazing.js?');
        expect(trayTitle('Edit file\nsrc/grazing.js\nDo you want to proceed?')).toBe('Edit this file?');
        expect(trayTitle('Create file\nDo you want to proceed?')).toBe('Create this file?');
        expect(trayTitle('Fetch\nhttps://example.test\nDo you want to proceed?')).toBe('Fetch this page?');
        expect(trayTitle('MCP tool\nDo you want to proceed?')).toBe('Do you want to proceed?');
        expect(trayTitle('Do you want to proceed?')).toBe('Do you want to proceed?');
        expect(promptCommand('Do you want to make this edit to grazing.js?')).toBeNull();
    });
});

describe('Claude Code 2.1.333', () => {
    it('reads the command between the fences, not the tip, the description or the note', () => {
        const prompt = parsePrompt(CLAUDE_BASH_2_1);
        if (prompt === null) throw new Error('no prompt');
        const model = trayModel(prompt, 'demo-app');
        expect(model.title).toBe('Run this command?');
        expect(model.command).toBe('ls && cat package.json && cat src/price.js; npm test 2>&1 | tail -40');
        expect(model.answers.map((answer) => answer.grant !== null)).toEqual([false, true, true, false]);
    });

    it('says what its grants allow: a pattern after a colon, and switching to auto mode', () => {
        expect(isPersistentGrant('Yes, and don\u2019t ask again for: npm test *')).toBe(true);
        expect(grantAllows('Yes, and don\u2019t ask again for: npm test *', 'demo-app')).toBe('Allows every npm test command in demo-app.');
        expect(grantAllows('Yes, and don\u2019t ask again for: ./scripts/release.sh *', 'demo-app')).toBe('Allows every ./scripts/release.sh command in demo-app.');
        const auto = 'Yes, and switch to auto mode · auto mode handles these prompts for you';
        expect(isPersistentGrant(auto)).toBe(true);
        expect(grantAllows(auto, 'demo-app')).toBe('Switches this session to auto mode, which stops asking before most actions, in demo-app.');
    });
});

describe('persistent grants', () => {
    it('knows a grant by its words', () => {
        expect(isPersistentGrant("Yes, and don't ask again for node --test commands")).toBe(true);
        expect(isPersistentGrant('Yes, and don’t ask again for this command')).toBe(true);
        expect(isPersistentGrant('Yes, allow all edits during this session')).toBe(true);
        expect(isPersistentGrant('Always allow')).toBe(true);
        expect(isPersistentGrant('Yes')).toBe(false);
        expect(isPersistentGrant('No, and tell Claude what to do differently')).toBe(false);
    });

    it('says what a grant allows, and where', () => {
        expect(grantAllows("Yes, and don't ask again for node --test commands", 'paddock-api')).toBe('Allows every node --test command in paddock-api.');
        expect(grantAllows("Yes, and don't ask again for `npm test` commands in /Users/ben/code/web", 'paddock-api')).toBe('Allows every npm test command in web.');
        expect(grantAllows("Yes, and don't ask again for Bash(npm test:*)", 'api')).toBe('Allows every npm test command in api.');
        expect(grantAllows("Yes, and don't ask again for this command", 'api')).toBe('Allows this command without asking again, in api.');
        expect(grantAllows('Yes, allow all edits during this session (shift+tab)', 'api')).toBe('Allows every edit for the rest of this session, in api.');
        expect(grantAllows("Yes, and don't ask again for these files", null)).toBe('Allows these files without asking again.');
        expect(grantAllows('Always allow', 'api')).toBe('Answers this kind of prompt without asking again, in api.');
        expect(grantAllows('Yes, allow all access to this folder during this session', 'api')).toBe('Allows every access to this folder for the rest of this session, in api.');
        expect(grantAllows('Yes, allow all similar commands for this session', 'api')).toBe('Allows every similar command for the rest of this session, in api.');
        expect(grantAllows("Yes, and don't ask again for git commands in /Users/ben/My Project", 'api')).toBe('Allows every git command in My Project.');
        expect(grantAllows("Yes, and don't ask again this session", 'api')).toBe('Allows it for the rest of this session, in api.');
    });

    it('names the place by the pane’s folder, or the workspace when the folder is home', () => {
        expect(grantPlace('/Users/ben/code/paddock-api', '/Users/ben', 'api: grazing days')).toBe('paddock-api');
        expect(grantPlace('/Users/ben/code/paddock-api/', '/Users/ben', 'api')).toBe('paddock-api');
        expect(grantPlace('/Users/ben', '/Users/ben/', 'api: grazing days')).toBe('api: grazing days');
        expect(grantPlace('/', null, 'notes')).toBe('notes');
        expect(grantPlace('', null, null)).toBeNull();
    });
});

describe('the answers', () => {
    it('marks the answer that hands the turn back to the composer', () => {
        expect(isTellChoice('No, and tell Claude what to do differently')).toBe(true);
        expect(isTellChoice('No, and tell Codex what to do differently')).toBe(true);
        expect(isTellChoice('No, provide feedback')).toBe(true);
        expect(isTellChoice('No')).toBe(false);
        const prompt = parsePrompt(CLAUDE_BASH);
        if (prompt === null) throw new Error('no prompt');
        expect(trayAnswers(prompt, 'api').map((answer) => [answer.choice.hint, answer.grant !== null, answer.tell])).toEqual([
            ['1', false, false],
            ['2', true, false],
            ['3', false, true]
        ]);
    });

    it('offers a [y/N] question as No, then Yes, each submitted with Enter, with its default filled', () => {
        const prompt = parsePrompt('Do you want to perform these actions in workspace "prod"? [y/N] ');
        if (prompt === null) throw new Error('no prompt');
        expect(trayAnswers(prompt, null).map((answer) => [answer.choice.label, answer.choice.keys, answer.choice.submit, answer.primary])).toEqual([
            ['No', 'n', true, true],
            ['Yes', 'y', true, false]
        ]);
    });

    it('fills Yes for a [Y/n], and neither answer for a line prompt that marks no default, keeping No first', () => {
        const filled = (screen: string): readonly (readonly [string, boolean])[] => {
            const prompt = parsePrompt(screen);
            if (prompt === null) throw new Error('no prompt');
            return trayAnswers(prompt, null).map((answer) => [answer.choice.label, answer.primary] as const);
        };
        expect(filled('Install the missing packages? [Y/n]')).toEqual([
            ['No', false],
            ['Yes', true]
        ]);
        expect(filled('Install the missing packages? (y/n)')).toEqual([
            ['No', false],
            ['Yes', false]
        ]);
    });

    it('fills a menu’s first answer only', () => {
        const prompt = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. Yes, and don’t ask again for node commands', '  3. No (esc)'].join('\n'));
        if (prompt === null) throw new Error('no prompt');
        expect(trayAnswers(prompt, null).map((answer) => answer.primary)).toEqual([true, false, false]);
    });
});

describe('the tray’s notices', () => {
    it('says where to look in the pane rather than to open it, and never repeats its own Sent', () => {
        expect(trayNotice('No answer from the host. Open the pane to check.')).toBe('No answer from the host. Check the terminal before answering again.');
        expect(trayNotice('That reply did not go through. Open the pane.')).toBe('That reply did not go through. Answer it in the terminal with ⌨.');
        expect(trayNotice('The prompt changed. Check it again.')).toBe('The prompt changed. Check it again.');
        expect(trayNotice('Sent “Yes”')).toBeNull();
        expect(trayNotice(null)).toBeNull();
    });
});
