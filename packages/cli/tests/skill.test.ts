/**
 * `kelpi --skill` through the real bundle: that the built `dist/kelpi.js` finds the manual it
 * ships with, prints it on stdout and exits 0, with no daemon and no pane.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { runCLI } from './harness.js';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'skills', 'kelpi-agentic');
const read = (...parts: string[]): string => fs.readFileSync(path.join(SKILL_DIR, ...parts), 'utf8');

describe('kelpi --skill (bundle)', () => {
    it('prints the manual on stdout, without front matter', async () => {
        const result = await runCLI(['--skill']);
        expect(result.code).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout.startsWith('# Kelpi Agentic Development Skill\n')).toBe(true);
        expect(read('SKILL.md').endsWith(result.stdout)).toBe(true);
    });

    it('prints a topic', async () => {
        const result = await runCLI(['--skill', 'web']);
        expect(result.code).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout).toBe(read('topics', 'web.md'));
    });

    it('exits 1 and names the topics for one it does not have', async () => {
        const result = await runCLI(['--skill', 'nope']);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(/^kelpi --skill: unknown topic "nope" \(topics: .*\bweb\b.*\)\n$/);
    });

    it('is advertised by --help', async () => {
        const result = await runCLI(['--help']);
        expect(result.stderr).toContain('kelpi --skill [<topic>]');
    });
});
