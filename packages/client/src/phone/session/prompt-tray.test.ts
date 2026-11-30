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

    it('uses the screen’s own question, or the header when the question says nothing', () => {
        expect(trayTitle('Do you want to make this edit to grazing.js?')).toBe('Do you want to make this edit to grazing.js?');
        expect(trayTitle('Edit file\nsrc/grazing.js\nDo you want to proceed?')).toBe('Edit this file?');
        expect(trayTitle('Create file\nDo you want to proceed?')).toBe('Create this file?');
        expect(trayTitle('Fetch\nhttps://example.test\nDo you want to proceed?')).toBe('Fetch this page?');
        expect(trayTitle('MCP tool\nDo you want to proceed?')).toBe('MCP tool?');
        expect(trayTitle('Do you want to proceed?')).toBe('Do you want to proceed?');
        expect(promptCommand('Do you want to make this edit to grazing.js?')).toBeNull();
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

    it('offers a [y/N] question as No, then Yes, each submitted with Enter', () => {
        const prompt = parsePrompt('Do you want to perform these actions in workspace "prod"? [y/N] ');
        if (prompt === null) throw new Error('no prompt');
        expect(trayAnswers(prompt, null).map((answer) => [answer.choice.label, answer.choice.keys, answer.choice.submit])).toEqual([
            ['No', 'n', true],
            ['Yes', 'y', true]
        ]);
    });
});

describe('the tray’s notices', () => {
    it('says where to look in the pane rather than to open it, and never repeats its own Sent', () => {
        expect(trayNotice('No answer from the host. Open the pane to check.')).toBe('No answer from the host. Check the terminal before answering again.');
        expect(trayNotice('That reply did not go through. Open the pane.')).toBe('That reply did not go through. Answer it in the Terminal view.');
        expect(trayNotice('The prompt changed. Check it again.')).toBe('The prompt changed. Check it again.');
        expect(trayNotice('Sent “Yes”')).toBeNull();
        expect(trayNotice(null)).toBeNull();
    });
});
