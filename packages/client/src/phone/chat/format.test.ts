import { describe, expect, it } from 'vitest';

import { baseName, fileKind, firstSentence, folderOf, formatDuration, formatRunTime, imageAlt, imageCaption, spokenDuration, thumbBox } from './format';
import { image } from './fixtures';

describe('formatDuration', () => {
    it('says seconds, then minutes and seconds under ten minutes, then minutes, then hours', () => {
        expect(formatDuration(25_000)).toBe('25s');
        expect(formatDuration(112_000)).toBe('1m 52s');
        expect(formatDuration(190_000)).toBe('3m 10s');
        expect(formatDuration(360_000)).toBe('6m');
        expect(formatDuration(9 * 60_000 + 59_000)).toBe('9m 59s');
        expect(formatDuration(12 * 60_000 + 30_000)).toBe('12m');
        expect(formatDuration(65 * 60_000)).toBe('1h 5m');
        expect(formatDuration(2 * 3_600_000)).toBe('2h');
    });

    it('never says 0s for something that happened, nor breaks on nonsense', () => {
        expect(formatDuration(400)).toBe('under 1s');
        expect(formatDuration(-5)).toBe('0s');
        expect(formatDuration(Number.NaN)).toBe('0s');
    });

    it('gives a command a tenth of a second under ten seconds', () => {
        expect(formatRunTime(3_100)).toBe('3.1s');
        expect(formatRunTime(40)).toBe('0.0s');
        expect(formatRunTime(12_000)).toBe('12s');
    });
});

describe('spokenDuration', () => {
    it('says the same durations in words, for a screen reader', () => {
        expect(spokenDuration(23_000)).toBe('23 seconds');
        expect(spokenDuration(1_000)).toBe('1 second');
        expect(spokenDuration(112_000)).toBe('1 minute 52 seconds');
        expect(spokenDuration(360_000)).toBe('6 minutes');
        expect(spokenDuration(12 * 60_000 + 30_000)).toBe('12 minutes');
        expect(spokenDuration(65 * 60_000)).toBe('1 hour 5 minutes');
        expect(spokenDuration(2 * 3_600_000)).toBe('2 hours');
        expect(spokenDuration(400)).toBe('under 1 second');
        expect(spokenDuration(Number.NaN)).toBe('0 seconds');
    });
});

describe('files', () => {
    it('splits a display path into a name and a folder', () => {
        expect(baseName('src/grazing.js')).toBe('grazing.js');
        expect(folderOf('src/grazing.js')).toBe('src/');
        expect(folderOf('README.md')).toBe('');
        expect(baseName('docs/')).toBe('docs');
    });

    it('takes the kind from the viewer first, then the extension', () => {
        expect(fileKind({ display: 'notes/plan.md', viewer: 'markdown' })).toBe('doc');
        expect(fileKind({ display: 'notes/plan.md', viewer: 'text' })).toBe('doc');
        expect(fileKind({ display: 'data/paddocks.csv', viewer: 'csv' })).toBe('table');
        expect(fileKind({ display: 'data/paddocks.tsv', viewer: 'text' })).toBe('table');
        expect(fileKind({ display: 'assets/gate.png', viewer: 'none' })).toBe('image');
        expect(fileKind({ display: 'src/grazing.js', viewer: 'text' })).toBe('code');
        expect(fileKind({ display: 'Makefile', viewer: 'text' })).toBe('code');
    });
});

describe('images', () => {
    it('names an image by its source and size (§5.6)', () => {
        const shot = image('r', 'Browser screenshot', 1280, 800);
        expect(imageAlt(shot)).toBe('Browser screenshot, 1280 by 800');
        expect(imageCaption(shot)).toBe('Browser screenshot · 1280 × 800');
        expect(imageAlt(image('r', '  ', null, null))).toBe('Image');
    });

    it('fits a thumbnail inside its box with the aspect kept, and never enlarges it', () => {
        expect(thumbBox({ width: 1280, height: 800 }, 240)).toEqual({ width: 240, height: 150 });
        expect(thumbBox({ width: 900, height: 1200 }, 240)).toEqual({ width: 180, height: 240 });
        expect(thumbBox({ width: 100, height: 50 }, 240)).toEqual({ width: 100, height: 50 });
        expect(thumbBox({ width: null, height: null }, 240)).toEqual({ width: 180, height: 180 });
    });
});

describe('firstSentence', () => {
    it('takes the first sentence of a reply, without markdown', () => {
        expect(firstSentence('Fixed. `grazingDays` now rounds down.')).toBe('Fixed.');
        expect(firstSentence('**Done**: the plan is in docs/rotation.md')).toBe('Done: the plan is in docs/rotation.md');
        expect(firstSentence('a'.repeat(300)).length).toBe(140);
    });
});
