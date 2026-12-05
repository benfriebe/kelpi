/** Select text's Copy all over Chat (T8): the loaded chat as plain text. */

import { describe, expect, it } from 'vitest';

import { Conversation, image } from './fixtures';
import { chatPlainText } from './plain-text';

describe('the chat as plain text', () => {
    it('says who said what, folds the steps to their lines, and leaves thinking out', () => {
        const c = new Conversation();
        c.prompt('Label the paddocks');
        c.thinking(4000, 'Where are the labels drawn?');
        c.tool({ tool: 'read', name: 'Read', summary: 'Read grazing.js' });
        c.tool({ tool: 'shell', name: 'Bash', summary: 'Ran npm test', output: { head: 'not ok 1', tail: null, lines: 1, exitCode: 1, more: false } });
        c.text('Added the **label**.', '<p>Added the <strong>label</strong>.</p>');
        c.end(9000, 2);
        c.turn();
        c.notice('compacted', 'Context compacted · 182k to 31k tokens');
        c.peer('scout', 'The fence is fine.');
        expect(chatPlainText(c.items, 'claude')).toBe(
            ['You: Label the paddocks', '· Read grazing.js\n· Ran npm test (exit 1)', 'Claude: Added the **label**.', '(Context compacted · 182k to 31k tokens)', 'scout: The fence is fine.'].join('\n\n')
        );
        expect(chatPlainText([], 'codex')).toBe('');
    });

    it('copies a prompt with photos as drawn: no [Image #N], its line breaks kept (wave 3)', () => {
        const c = new Conversation();
        c.prompt('[Image #1] Which way?\nThe north one.', { images: [image('r', 'Pasted', 10, 10)] });
        expect(chatPlainText(c.items, 'codex')).toBe('You: Which way?\nThe north one.');
    });
});
