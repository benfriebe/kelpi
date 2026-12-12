/**
 * The control secret's file (wire-protocol.md §1.3): minted once per run dir, 0600, kept across
 * daemons, never clobbered by a racing one, and compared in constant time.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { isControlSecret } from '@kelpi/protocol';

import { controlSecretMatches, controlSecretPath, ensureControlSecret, generateControlSecret, readControlSecret } from './secret.js';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function runDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpid-secret-'));
    dirs.push(dir);
    return path.join(dir, 'run');
}

describe('the control secret file', () => {
    it('is minted once, 0600, and read back unchanged by the next daemon', () => {
        const dir = runDir();
        expect(readControlSecret(dir)).toBeUndefined();
        const first = ensureControlSecret(dir);
        expect(isControlSecret(first)).toBe(true);
        expect(fs.statSync(controlSecretPath(dir)).mode & 0o777).toBe(0o600);
        expect(fs.readFileSync(controlSecretPath(dir), 'utf8')).toBe(`${first}\n`);
        expect(ensureControlSecret(dir)).toBe(first);
        expect(readControlSecret(dir)).toBe(first);
        // No temporary file is left behind.
        expect(fs.readdirSync(dir)).toEqual(['control.secret']);
    });

    it('is named control.secret and is not protocol-versioned', () => {
        expect(path.basename(controlSecretPath('/r'))).toBe('control.secret');
    });

    it('keeps the file a racing daemon already wrote', () => {
        const dir = runDir();
        fs.mkdirSync(dir, { recursive: true });
        const theirs = generateControlSecret();
        fs.writeFileSync(controlSecretPath(dir), `${theirs}\n`, { mode: 0o600 });
        expect(ensureControlSecret(dir)).toBe(theirs);
    });

    it('replaces a malformed file, and tightens a loose mode', () => {
        const dir = runDir();
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(controlSecretPath(dir), 'not a secret\n', { mode: 0o600 });
        const minted = ensureControlSecret(dir);
        expect(isControlSecret(minted)).toBe(true);
        expect(readControlSecret(dir)).toBe(minted);

        fs.chmodSync(controlSecretPath(dir), 0o644);
        expect(ensureControlSecret(dir)).toBe(minted);
        expect(fs.statSync(controlSecretPath(dir)).mode & 0o777).toBe(0o600);
    });

    it('compares in constant time, and only a string can match', () => {
        const secret = generateControlSecret();
        expect(controlSecretMatches(secret, secret)).toBe(true);
        expect(controlSecretMatches(secret, generateControlSecret())).toBe(false);
        expect(controlSecretMatches(secret, secret.slice(1))).toBe(false);
        expect(controlSecretMatches(secret, `${secret} `)).toBe(false);
        expect(controlSecretMatches(secret, undefined)).toBe(false);
        expect(controlSecretMatches(secret, 42)).toBe(false);
        expect(controlSecretMatches('', '')).toBe(false);
    });
});
