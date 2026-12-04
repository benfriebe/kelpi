import { expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION as HARNESS_PROTOCOL_VERSION, WS_PROTOCOL_VERSION as HARNESS_WS_PROTOCOL_VERSION } from './stack.mjs';
import { PROTOCOL_VERSION } from '../../../packages/protocol/src/index.ts';
import { WS_PROTOCOL_VERSION } from '../../../packages/protocol/src/ws/messages.ts';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const stackFile = fileURLToPath(new URL('./stack.mjs', import.meta.url));

/**
 * The client's live smoke stays dependency-free by design and declares its own constants;
 * `packages/client/src/app/smoke-contract.test.ts` holds those to the protocol package.
 */
const SELF_GUARDED = new Set([path.join(repoRoot, 'packages', 'client', 'scripts', 'smoke.mjs')]);

/** Every .mjs under a directory: the harness's scenarios, audit steps and storms. */
function mjsFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : mjsFiles(full);
        return entry.name.endsWith('.mjs') ? [full] : [];
    });
}

/** scripts/ plus every package's own scripts/ (the shell's web and PWA smokes live there). */
function harnessFiles() {
    const packages = path.join(repoRoot, 'packages');
    const packageScripts = fs.readdirSync(packages, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => path.join(packages, entry.name, 'scripts'));
    return [path.join(repoRoot, 'scripts'), ...packageScripts].flatMap(mjsFiles);
}

it('the harness says hello at the protocol version the daemon speaks', () => {
    expect(HARNESS_WS_PROTOCOL_VERSION).toBe(WS_PROTOCOL_VERSION);
    expect(HARNESS_PROTOCOL_VERSION).toBe(PROTOCOL_VERSION);
});

it('no harness socket says hello at any other version', () => {
    // A hello the daemon refuses gets no welcome, and a script waiting on one hangs the battery (#403).
    const stale = [];
    for (const file of harnessFiles()) {
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, index) => {
            const match = /protocolVersion:\s*([A-Za-z_0-9]+)/.exec(line);
            if (!match) return;
            const value = match[1];
            if (value === 'WS_PROTOCOL_VERSION' || value === String(WS_PROTOCOL_VERSION)) return;
            stale.push(`${path.relative(repoRoot, file)}:${index + 1}: protocolVersion: ${value}`);
        });
    }
    expect(stale).toEqual([]);
});

it('no harness script keeps its own copy of the hello version', () => {
    // A local `const WS_PROTOCOL_VERSION = 3` passes the scan above (the hello names the constant)
    // and still says hello at a version the daemon refuses: web-smoke.mjs did, at 3 against 4.
    // Scripts import it from stack.mjs, the one copy the first test holds to the protocol package.
    const copies = [];
    for (const file of harnessFiles()) {
        if (file === stackFile || SELF_GUARDED.has(file)) continue;
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, index) => {
            const code = line.trim();
            if (code.startsWith('//') || code.startsWith('*')) return;
            if (/\bWS_PROTOCOL_VERSION\s*=\s*\d/.test(code)) copies.push(`${path.relative(repoRoot, file)}:${index + 1}: ${code}`);
        });
    }
    expect(copies).toEqual([]);
});
