import { describe, expect, it } from 'vitest';

import { sessionOffersText, sessionViewModes } from './session-view';

const SHELL = { type: 'shell', agentKind: null } as const;
const CLAUDE = { type: 'shell', agentKind: 'claude' } as const;
const MARKDOWN = { type: 'markdown', agentKind: null } as const;

describe('what a pane can be shown as', () => {
    it('offers a terminal pane, agent or shell, as the terminal and as text, and no Chat until the transcript exists', () => {
        expect(sessionViewModes(SHELL)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(CLAUDE)).toEqual(['terminal', 'text']);
        expect(sessionViewModes(MARKDOWN)).toEqual(['terminal']);
        expect(sessionViewModes(null)).toEqual(['terminal']);
    });

    it('gives Find, Copy last output and Select text to terminal panes only', () => {
        expect(sessionOffersText(SHELL)).toBe(true);
        expect(sessionOffersText(CLAUDE)).toBe(true);
        expect(sessionOffersText(MARKDOWN)).toBe(false);
        expect(sessionOffersText(null)).toBe(false);
    });
});
