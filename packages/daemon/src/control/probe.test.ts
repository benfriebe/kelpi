import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { probeControlPing, readHttpEndpoint, requestControl } from './probe.js';
import { generateControlSecret } from './secret.js';
import { createControlServer } from './server.js';

describe('live HTTP endpoint from ping', () => {
    it.each(['127.0.0.1', '0.0.0.0', '::1', '::'])('preserves the bound address %s', host => {
        expect(readHttpEndpoint({ http: { host, port: 43210 } })).toEqual({ host, port: 43210 });
    });

    it.each([undefined, null, [], {}, { host: 'localhost', port: 43210 },
        { host: '127.0.0.1', port: 0 }, { host: '127.0.0.1', port: 65536 },
        { host: '127.0.0.1', port: '43210' }, { host: '::1', port: 1.5 }
    ])('leaves missing or malformed binding %j unknown', http => {
        expect(readHttpEndpoint({ http })).toBeUndefined();
    });
});

describe('a probe of the TCP route (wire-protocol.md §1.3)', () => {
    it('opens with the secret when it has one, and is refused without it', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kelpid-probe-'));
        const secret = generateControlSecret();
        const server = createControlServer({
            socketPath: path.join(dir, 'c.sock'),
            tcpPort: 0,
            tcpSecret: secret,
            dispatcher: (message, reply) => {
                reply?.send({ ok: true, command: message.command, pid: 4242 });
                reply?.close();
            }
        });
        await server.start();
        try {
            const port = server.tcpPort as number;
            expect(await probeControlPing({ port, secret })).toMatchObject({ alive: true, pid: 4242 });
            expect(await requestControl({ port, secret }, { command: 'ping' })).toMatchObject({ ok: true, command: 'ping' });
            // Without the secret something still answers, so the port is not stale; it refuses.
            const refused = await probeControlPing({ port });
            expect(refused.alive).toBe(true);
            expect(refused.reply).toMatchObject({ ok: false, code: 'unauthorized' });
        } finally {
            await server.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
