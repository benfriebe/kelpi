/**
 * Quick replies: the pieces every surface that shows a waiting pane shares, so the Inbox's cards
 * (`inbox/`), the session's header and its tray (`session/PhoneTray.tsx`) read one prompt and one
 * wait clock. The prompt itself comes from `prompt-capture.ts`, which reads it once per wait and
 * sends an answer only to the screen it read.
 */

import { useEffect, type ReactElement } from 'react';

import type { KelpiRuntime } from '../state';
import { useWaitClock, waitedFor } from './attention';
import { requestPrompt, usePhonePrompt, type PhonePromptEntry } from './prompt-capture';

export interface PhoneReplyTarget {
    /** The attention item's key: `host/pane`. */
    readonly key: string;
    readonly runtime: KelpiRuntime;
    readonly paneID: string;
}

/** "4m": how long this page has seen the item waiting, kept current by the shared clock. */
export function WaitedFor(props: { readonly itemKey: string }): ReactElement {
    const now = useWaitClock();
    return <>{waitedFor(props.itemKey, now)}</>;
}

/** The waiting pane's prompt, asked for on first use and live after. */
export function useWaitingPrompt(target: PhoneReplyTarget | null): PhonePromptEntry | undefined {
    const entry = usePhonePrompt(target?.key ?? '');
    // Asked again whenever the reading is gone: a host that dropped and came back has had its
    // reading forgotten, and a surface still showing the wait should read it afresh.
    const missing = entry === undefined;
    useEffect(() => {
        if (target !== null && missing) requestPrompt(target.key, target.runtime, target.paneID);
    }, [target?.key, target?.runtime, target?.paneID, missing]);
    return target === null ? undefined : entry;
}
