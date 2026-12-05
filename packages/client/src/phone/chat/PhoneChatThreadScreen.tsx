/**
 * A subagent's chat, pushed over the session's Chat (CHAT-VIEW.md §5.1 `chat-thread`, §5.2
 * "Subagents", task T8).
 *
 * An Agent row (Claude's Task or Agent call, Codex's `spawn_agent` and its `SubAgentActivity`)
 * names the thread the subagent wrote; its chevron pushes this screen, one level of the phone's
 * stack, so Back (the header's ‹, the system's gesture) returns to the pane's chat exactly where it
 * was: that chat stays mounted and following under this screen, and nothing of it is rebuilt.
 *
 * What it is:
 *
 *   - **The same parts.** `PhoneChatView` with the subagent's `thread`, so every verb names it
 *     (`transcript-window`, `-follow`, `-item`, and the image route), and the daemon finds the file
 *     beside the pane's transcript (T4 `threads.ts`).
 *   - **Read only** (§5.2 "read-only, no dock"). No composer, no tray, no bubbles of the dock's, and
 *     no call drawn as waiting: a subagent's permission prompts are answered in the pane's own chat.
 *   - **The header says whose it is**: "Explore · subagent", and under it the parent row's summary
 *     and status, live from the pane's chat as that chat follows (`useCachedChatFeed`): working with
 *     its timer, finished with its steps and time, failed, or stopped.
 *
 * A subagent's own subagent pushes another of these; each Back takes one away.
 */

import { useMemo, type ReactElement } from 'react';

import type { ToolItem } from '@kelpi/core/transcript';

import { tokens } from '../../chrome/tokens';
import { PhoneGlyph } from '../glyphs';
import { PHONE_BOTTOM_GUTTER, PHONE_SAFE_AREA } from '../ui';
import { LiveTime, ChatClockProvider, createTickingClock, fixedClock } from './clock';
import { formatDuration, plural } from './format';
import { PhoneChatView, type PhoneChatViewProps } from './PhoneChatView';
import { chatStyle } from './style';
import { subagentType } from './tool-facts';
import { useCachedChatFeed } from './use-chat-feed';

const CLOCK = createTickingClock();

export interface PhoneChatThreadScreenProps extends Omit<PhoneChatViewProps, 'thread' | 'readOnly' | 'waiting' | 'running' | 'workingSince' | 'bottomInset'> {
    readonly thread: string;
    /** The parent's Agent row: its id in the pane's chat (`host/pane`), read live from that chat. */
    readonly item: string;
    /** The pane works: its subagent may too, until its row says it finished. */
    readonly paneRunning: boolean;
    /** Where the pane's own chat came from, for Back's words ("Chat"). */
    readonly backLabel?: string | undefined;
    readonly onBack: () => void;
}

/** The parent row's status in words, and whether the subagent still works. */
export function subagentStatus(item: ToolItem | null, paneRunning: boolean): { readonly words: string; readonly working: boolean; readonly tone: 'plain' | 'working' | 'error' } {
    if (item === null) return paneRunning ? { words: 'Working', working: true, tone: 'working' } : { words: 'Subagent', working: false, tone: 'plain' };
    switch (item.status) {
        case 'running':
        case 'pending-permission':
            return { words: paneRunning ? 'Working' : 'Waiting', working: paneRunning, tone: 'working' };
        case 'error':
            return { words: 'Failed', working: false, tone: 'error' };
        case 'interrupted':
            return { words: 'Stopped', working: false, tone: 'plain' };
        case 'denied':
            return { words: 'You said no', working: false, tone: 'plain' };
        case 'ok': {
            const steps = item.subagent?.steps ?? null;
            const facts = [steps === null ? null : plural(steps, 'step'), item.durationMs === null ? null : formatDuration(item.durationMs)].filter((word): word is string => word !== null);
            return { words: ['Finished', ...facts].join(' · '), working: false, tone: 'plain' };
        }
    }
}

export function PhoneChatThreadScreen(props: PhoneChatThreadScreenProps): ReactElement {
    const { thread, item: itemID, paneRunning, onBack, backLabel, ...chat } = props;
    const parentFeed = useCachedChatFeed(`${chat.hostKey}/${chat.paneID}`);
    const parent = useMemo(() => {
        const found = parentFeed?.items.find((each) => each.id === itemID);
        return found?.kind === 'tool' ? found : null;
    }, [parentFeed, itemID]);
    const type = parent === null ? null : subagentType(parent);
    const title = `${type ?? 'Agent'} · subagent`;
    const status = subagentStatus(parent, paneRunning);
    const clock = useMemo(() => (chat.now === undefined ? CLOCK : fixedClock(chat.now)), [chat.now]);
    const colour = status.tone === 'error' ? chatStyle.errorLine : status.tone === 'working' ? tokens.accent : tokens.textSecondary;

    return (
        <div data-testid="phone-chat-thread" data-thread={thread} data-thread-status={status.working ? 'working' : (parent?.status ?? 'unknown')} className="flex h-full min-h-0 flex-col" style={{ background: tokens.windowBackground }}>
            <div className="shrink-0 border-b" style={{ borderColor: tokens.divider, paddingTop: PHONE_SAFE_AREA.top }}>
                <div className="flex h-[52px] items-center gap-[4px] pr-[14px] pl-[4px]">
                    <button
                        type="button"
                        data-testid="phone-chat-thread-back"
                        aria-label={`Back to ${backLabel ?? 'the chat'}`}
                        className="flex h-[44px] shrink-0 items-center gap-[2px] rounded-[12px] pr-[8px] pl-[4px] text-[15px] font-medium"
                        style={{ color: tokens.accent }}
                        onClick={onBack}
                    >
                        <PhoneGlyph name="chevron-left" size={20} weight={2.4} />
                        <span className="max-w-[88px] truncate">{backLabel ?? 'Chat'}</span>
                    </button>
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span data-testid="phone-chat-thread-title" className="truncate text-[15px] leading-tight font-semibold" style={{ color: tokens.textPrimary }}>
                            {title}
                        </span>
                        <span data-testid="phone-chat-thread-status" className="truncate text-[12.5px] leading-[1.3]" style={{ color: tokens.textSecondary }}>
                            <span style={{ color: colour }}>
                                {status.words}
                                {status.working && parent !== null ? (
                                    <>
                                        {' · '}
                                        <ChatClockProvider clock={clock}>
                                            <LiveTime since={parent.at} />
                                        </ChatClockProvider>
                                    </>
                                ) : null}
                            </span>
                            {parent === null ? null : ` · ${parent.summary}`}
                        </span>
                    </span>
                </div>
            </div>
            <div className="min-h-0 flex-1">
                <PhoneChatView {...chat} thread={thread} readOnly running={status.working} waiting={false} workingSince={parent?.status === 'running' ? parent.at : null} bottomInset={0} />
            </div>
            <div aria-hidden className="shrink-0" style={{ height: PHONE_BOTTOM_GUTTER, background: tokens.windowBackground }} />
        </div>
    );
}
