/**
 * The phone shell's part in a share from another app (CHAT-VIEW.md §5.5, task T9): read what the
 * service worker kept, open "Attach to…" over whatever is on screen, and on a pick put the files on
 * that pane's draft (an image prepared as a photo where it decodes, anything else sent as it is;
 * uploading at once to its host) and open its session.
 *
 * Kept out of `PhoneShell.tsx` but for one call and one sheet, so the shell grows by a few lines.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { PhoneHostReading } from '../fleet';
import type { PhoneStatusKind } from '../kit';
import type { PhoneHostModel } from '../model';
import { agentTaskTitle } from '../naming';
import { composerKey, sharedComposerMemory } from '../session/composer-memory';
import { agentName, attachableAgent, composerAgent } from '../session/composer-send';
import { attachmentSet, runtimeUploader } from './attachments';
import type { ShareTarget } from './PhoneShareSheet';
import { dropShare, readShareHash, readShares, type PendingShare } from './share';

/** The agent pane this phone last showed (`host/pane`): "Last opened" in the sheet, after a cold start too. */
export const LAST_AGENT_PANE_KEY = 'kelpi.phone.last-agent-pane';

function readLast(): string | null {
    try {
        return localStorage.getItem(LAST_AGENT_PANE_KEY);
    } catch {
        return null;
    }
}

function writeLast(key: string): void {
    try {
        localStorage.setItem(LAST_AGENT_PANE_KEY, key);
    } catch {
        // A full or blocked storage only costs the "Last opened" mark.
    }
}

/** The agent panes a share can go to, on every host this phone has a live link to. */
export function shareTargets(fleet: readonly PhoneHostReading[], last: string | null): ShareTarget[] {
    const targets: ShareTarget[] = [];
    for (const reading of fleet) {
        if (reading.connection !== 'connected') continue;
        for (const workspace of reading.workspaces) {
            for (const pane of workspace.panes) {
                const agent = composerAgent(pane.agentKind);
                if (pane.type !== 'shell' || !attachableAgent(agent)) continue;
                const task = agentTaskTitle(pane.title, pane.agentKind, pane.workingDirectory, '');
                const name = pane.label !== null && pane.label !== undefined && pane.label !== '' ? pane.label : agentName(agent);
                const status: PhoneStatusKind = pane.status === 'running' ? 'working' : pane.status === 'waitingForInput' ? 'finished' : 'idle';
                targets.push({
                    hostKey: reading.host.key,
                    hostName: reading.host.name,
                    workspaceID: workspace.id,
                    workspaceName: workspace.name,
                    paneID: pane.id,
                    title: task === null ? name : `${name} · ${task}`,
                    waiting: pane.status === 'waitingForInput',
                    last: last === `${reading.host.key}/${pane.id}`,
                    status
                });
            }
        }
    }
    return targets;
}

export interface PhoneShareInput {
    readonly fleet: readonly PhoneHostReading[];
    readonly hosts: readonly PhoneHostModel[];
    /** The origin's first snapshot has landed. */
    readonly ready: boolean;
    /** The agent pane on screen (`host/pane`), noted as the last one; null for anything else. */
    readonly shownAgentPane: string | null;
    readonly openSheet: () => void;
    readonly closeSheet: () => void;
    readonly openPane: (hostKey: string, workspaceID: string, paneID: string) => void;
}

export interface PhoneShare {
    readonly files: readonly File[];
    readonly targets: readonly ShareTarget[];
    readonly looking: boolean;
    readonly failed: boolean;
    readonly hostCount: number;
    readonly onPick: (target: ShareTarget) => void;
    readonly onClose: () => void;
}

export function usePhoneShare(input: PhoneShareInput): PhoneShare {
    const [shares, setShares] = useState<readonly PendingShare[]>([]);
    const [failed, setFailed] = useState(() => readShareHash(globalThis.location?.hash ?? '')?.kind === 'failed');
    const open = useRef(input.openSheet);
    open.current = input.openSheet;

    // The fragment is read once, then taken off the address so a reload does not ask again.
    useEffect(() => {
        const loc = globalThis.location;
        if (loc === undefined) return;
        const landing = readShareHash(loc.hash);
        if (landing === null) return;
        try {
            window.history.replaceState(window.history.state, '', `${loc.pathname}${loc.search}`);
        } catch {
            // The fragment stays; it is read only on this mount.
        }
        if (landing.kind === 'failed') open.current();
    }, []);

    // What the worker kept: on load, and whenever Kelpi comes back on screen.
    const seen = useRef('');
    useEffect(() => {
        let live = true;
        const take = (): void => {
            if (document.visibilityState === 'hidden') return;
            void readShares().then((list) => {
                if (!live) return;
                const ids = list.map((share) => share.id).join(',');
                if (ids === seen.current) return;
                seen.current = ids;
                setShares(list);
                if (list.length > 0) open.current();
            });
        };
        take();
        document.addEventListener('visibilitychange', take);
        return () => {
            live = false;
            document.removeEventListener('visibilitychange', take);
        };
    }, []);

    useEffect(() => {
        if (input.shownAgentPane !== null) writeLast(input.shownAgentPane);
    }, [input.shownAgentPane]);

    const files = useMemo(() => shares.flatMap((share) => share.files), [shares]);
    const targets = useMemo(() => shareTargets(input.fleet, readLast()), [input.fleet]);
    const looking = !input.ready || input.fleet.some((reading) => !reading.known && reading.connection !== 'rejected' && reading.connection !== 'closed');

    const finish = useCallback((): void => {
        for (const share of shares) void dropShare(share.id);
        seen.current = '';
        setShares([]);
        setFailed(false);
        input.closeSheet();
    }, [input, shares]);

    const onPick = useCallback(
        (target: ShareTarget): void => {
            const host = input.hosts.find((entry) => entry.key === target.hostKey);
            if (host === undefined) return;
            const set = attachmentSet(composerKey(host.key, target.paneID), sharedComposerMemory());
            set.bind(runtimeUploader(host.runtime, target.paneID));
            // Each by what it is: an image as a photo where it decodes, anything else as it is.
            set.add(files, 'any');
            finish();
            input.openPane(target.hostKey, target.workspaceID, target.paneID);
        },
        [finish, input, files]
    );

    return { files, targets, looking, failed, hostCount: input.fleet.length, onPick, onClose: finish };
}
