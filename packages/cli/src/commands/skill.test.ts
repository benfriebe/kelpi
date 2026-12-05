import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { skillManual, skillTopics, stripFrontMatter, type SkillManualFs } from './skill.js';

/** The real bundled skill, as a checkout carries it. */
const BUNDLED = fileURLToPath(new URL('../../resources/skills/kelpi-agentic', import.meta.url));

/** An in-memory skill directory at `/skill`. */
function fixture(files: Record<string, string>): SkillManualFs {
    return {
        readFile: (file) => files[file] ?? null,
        listDir: (dir) =>
            Object.keys(files)
                .filter((file) => path.dirname(file) === dir)
                .map((file) => path.basename(file))
    };
}

const FILES = {
    '/skill/SKILL.md': '---\nname: kelpi-agentic\ndescription: >\n  A skill.\n---\n\n# Manual\n\nBody.\n',
    '/skill/topics/web.md': '# Web\n',
    '/skill/topics/plugins.md': '# Plugins\n',
    '/skill/topics/NOTES.txt': 'not a topic\n'
};

describe('kelpi --skill', () => {
    it('should print the manual without its front matter', () => {
        expect(skillManual([], ['/skill'], fixture(FILES))).toEqual({ ok: true, text: '# Manual\n\nBody.\n' });
    });

    it('should leave a document with no front matter alone', () => {
        expect(stripFrontMatter('# Manual\n\n---\n\nBody.\n')).toBe('# Manual\n\n---\n\nBody.\n');
    });

    it('should print a topic', () => {
        expect(skillManual(['web'], ['/skill'], fixture(FILES))).toEqual({ ok: true, text: '# Web\n' });
    });

    it('should use the first directory that holds a SKILL.md', () => {
        expect(skillManual(['web'], ['/missing', '/skill'], fixture(FILES))).toEqual({ ok: true, text: '# Web\n' });
    });

    it('should name the topics when asked for one it does not have', () => {
        expect(skillManual(['nope'], ['/skill'], fixture(FILES))).toEqual({
            ok: false,
            message: 'unknown topic "nope" (topics: plugins, web)'
        });
    });

    it('should not read a file outside the topics directory', () => {
        const fsys = fixture({ ...FILES, '/skill/SKILL.md.md': 'leak\n', '/secret.md': 'leak\n' });
        for (const topic of ['../SKILL.md', '../../secret', 'web/../../SKILL.md', '/secret', 'Web', '.']) {
            expect(skillManual([topic], ['/skill'], fsys)).toMatchObject({ ok: false });
        }
    });

    it('should refuse a second argument', () => {
        expect(skillManual(['web', 'plugins'], ['/skill'], fixture(FILES))).toEqual({
            ok: false,
            message: 'takes one topic, got: web plugins'
        });
    });

    it('should list the topics for --help', () => {
        const result = skillManual(['--help'], ['/skill'], fixture(FILES));
        expect(result).toMatchObject({ ok: true });
        expect(result.ok && result.text).toContain('kelpi --skill [<topic>]');
        expect(result.ok && result.text).toContain('Topics: plugins, web');
    });

    it('should say so when the build carries no manual', () => {
        expect(skillManual([], ['/missing'], fixture(FILES))).toEqual({
            ok: false,
            message: 'this build carries no bundled manual'
        });
        expect(skillManual(['web'], [], fixture(FILES))).toMatchObject({ ok: false });
    });

    it('should print the bundled manual and every bundled topic from a checkout', () => {
        const manual = skillManual([], [BUNDLED]);
        expect(manual.ok && manual.text.startsWith('# Kelpi Agentic Development Skill\n')).toBe(true);
        const topics = skillTopics(BUNDLED);
        expect(topics.length).toBeGreaterThan(0);
        for (const topic of topics) {
            expect(skillManual([topic], [BUNDLED])).toEqual({
                ok: true,
                text: fs.readFileSync(path.join(BUNDLED, 'topics', `${topic}.md`), 'utf8')
            });
        }
    });
});
