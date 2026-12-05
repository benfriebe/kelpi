/**
 * The chat lab inside the REAL session shell (task T5's screenshots), DEV ONLY.
 *
 * The daemon's transcript verbs (T4) are built in parallel with the Chat view, and a dev-hmr
 * sandbox's agent panes have no transcript anyway (their hooks name none, and nothing may touch
 * the owner's real `~/.claude`). So with `?chat-lab=<scene>` on the app's own address, `main.tsx`
 * hands the shell this: every Claude Code and Codex pane is treated as having a transcript, and
 * each one's transcript is the scene, served from memory by the fake transport
 * (`../fake-transport.ts`) with the lab's invented pictures (`./images.ts`). The header, the dock,
 * the tray, the toolbar and the panes are the sandbox's own; only the conversation is invented.
 *
 *   ?chat-lab=01-claude-chat     one of `../fixtures.ts`'s scenes (the mockups', `parts`, `read-turn`,
 *                                `read-turn-then`)
 *   ?chat-lab=t1-claude          T1's synthetic transcripts through T1's normaliser
 *   ?chat-lab=t1-codex           (`./t1-scenes.json`, kept current by `../t1-scenes.test.ts`)
 *   &chat-lab-live=1             append the scene's last turn a step a second, to watch following
 *
 * `main.tsx` imports this only when `import.meta.env.DEV` is true and the address asks for it,
 * so a production build drops the branch, this file and every fixture with it.
 */

import type { ChatItem, TranscriptAgent } from '@kelpi/core/transcript';

import type { PhoneChatLab } from '../../PhoneShell';
import { createFakeChatTransport, type FakeTranscriptInit } from '../fake-transport';
import { CHAT_SCENES } from '../fixtures';
import { labImageSource } from './images';
import t1ScenesText from './t1-scenes.json?raw';

function sceneFor(name: string): FakeTranscriptInit & { readonly agent: TranscriptAgent; readonly threads?: Readonly<Record<string, readonly ChatItem[]>> } {
    if (name === 't1-claude' || name === 't1-codex') {
        const items = (JSON.parse(t1ScenesText) as Record<'claude' | 'codex', ChatItem[]>)[name === 't1-claude' ? 'claude' : 'codex'];
        return { agent: name === 't1-claude' ? 'claude' : 'codex', title: null, items, pending: null };
    }
    const make = CHAT_SCENES[name] ?? CHAT_SCENES['01-claude-chat'];
    const scene = (make as () => ReturnType<NonNullable<(typeof CHAT_SCENES)[string]>>)();
    // The scene's clock moved to now, so a running row's timer and the viewer's times read as live.
    const shift = Date.now() - scene.now;
    const items = scene.items.map((item) => ({ ...item, at: item.at + shift }));
    const threads = scene.threads === undefined ? undefined : Object.fromEntries(Object.entries(scene.threads).map(([thread, held]) => [thread, held.map((item) => ({ ...item, at: item.at + shift }))]));
    return { agent: scene.agent, title: scene.title, items, pending: scene.pending, ...(threads === undefined ? {} : { threads }) };
}

export function chatLabForShell(search: string): PhoneChatLab {
    const params = new URLSearchParams(search);
    const scene = sceneFor(params.get('chat-lab') ?? '01-claude-chat');
    const live = params.get('chat-lab-live') === '1';
    const transport = createFakeChatTransport({ imageURL: (image) => labImageSource(image) });
    const seeded = new Set<string>();
    const seed = (paneID: string): void => {
        if (seeded.has(paneID)) return;
        seeded.add(paneID);
        // T8: a scene's subagents, each its own thread of the pane.
        for (const [thread, items] of Object.entries(scene.threads ?? {})) transport.set(paneID, { agent: scene.agent, title: null, items: [...items], pending: null }, thread);
        if (!live) {
            transport.set(paneID, scene);
            return;
        }
        // Live: the scene less its last turn, then that turn a step a second.
        const lastTurn = scene.items.at(-1)?.turn;
        const held = scene.items.filter((item) => item.turn === lastTurn);
        transport.set(paneID, { ...scene, items: scene.items.filter((item) => item.turn !== lastTurn), pending: null });
        held.forEach((item, at) => setTimeout(() => transport.append(paneID, [item]), 1_000 * (at + 1)));
    };
    const seeding: typeof transport = {
        ...transport,
        window: (request) => {
            seed(request.paneID);
            return transport.window(request);
        },
        follow: (request, events) => {
            seed(request.paneID);
            return transport.follow(request, events);
        },
        item: (request) => {
            seed(request.paneID);
            return transport.item(request);
        }
    };
    return { transport: () => seeding, assumeTranscripts: true };
}
