/**
 * The small pieces the phone's screens and sheets share: a host's reachability dot, the waiting
 * badge, what a pane is called and the glyph its type wears. One place, so the surfaces cannot
 * drift into different looks for the same fact. The rebuild's own parts are the kit (`kit/`).
 */

import type { ReactElement, ReactNode } from 'react';

import { tokens } from '../chrome/tokens';
import type { ConnectionStatus } from '../connection';
import { homeAbbreviated, paneDisplayTitle, type PaneModel } from '../grid';
import { PhoneGlyph, type PhoneGlyphName } from './glyphs';
import { Avatar } from './kit/Avatar';
import type { PhoneHostKind } from './model';
import { phoneStyle } from './style';

/** The glyph a pane wears in the switcher, the session's header and its actions sheet. */
export function paneTypeGlyph(pane: Pick<PaneModel, 'type' | 'agentKind'>): PhoneGlyphName {
    if (pane.agentKind !== null) return 'agent';
    switch (pane.type) {
        case 'markdown':
            return 'doc';
        case 'diff':
            return 'diff';
        case 'scratchpad':
            return 'note';
        case 'csv':
            return 'table';
        case 'image':
            return 'image';
        case 'web':
            return 'globe';
        case 'plugin':
            return 'plugin';
        default:
            return 'terminal';
    }
}

/**
 * What the phone calls a pane, in words and never as a path (DESIGN.md §2.4, "Words, not paths"):
 *
 *   1. the name a person gave it;
 *   2. the agent running in it ("Claude", "Codex"), because that is what a person is looking for
 *      in a list of six;
 *   3. for a file pane, the file's name; for a web pane, the page's title;
 *   4. for a terminal, its title (the command a shell puts there while it runs one), unless that
 *      title is only where it is: a path, or `user@host:path`, which is what most shells put there
 *      at a prompt. Then it is simply "Terminal".
 */
export function phonePaneTitle(pane: PaneModel, homeDirectory: string): string {
    if (pane.label !== null && pane.label.length > 0) return pane.label;
    if (pane.agentKind !== null) return agentName(pane.agentKind);
    if (pane.type === 'web') return pane.title !== null && pane.title.trim().length > 0 ? pane.title.trim() : 'Web page';
    if (pane.type !== 'shell') return paneDisplayTitle(pane, homeDirectory);
    const title = pane.title?.trim() ?? '';
    return title.length === 0 || titleIsAPlace(title, pane.workingDirectory, homeDirectory) ? 'Terminal' : title;
}

/** "claude" is "Claude", "codex" is "Codex": an agent's name, as its makers write it. */
export function agentName(kind: string): string {
    return kind.length === 0 ? 'Agent' : kind.charAt(0).toUpperCase() + kind.slice(1);
}

/** A title that only says where the shell is: a path, `~`, `host:path`, or the directory itself. */
function titleIsAPlace(title: string, workingDirectory: string, homeDirectory: string): boolean {
    if (title.startsWith('/') || title.startsWith('~')) return true;
    if (/^[^\s]*:\s*[~/]/.test(title)) return true;
    if (workingDirectory.length > 0 && (title === workingDirectory || title === homeAbbreviated(workingDirectory, homeDirectory))) return true;
    return false;
}

/** The dot beside a host's name: green when reachable, amber while dialling, grey otherwise. */
export function hostDotColor(status: ConnectionStatus): string {
    if (status === 'connected') return tokens.statusRunning;
    if (status === 'connecting' || status === 'reconnecting') return tokens.activeAgent;
    return tokens.statusInactive;
}

/** What kind of host it is, in the words a host card puts before its reachability. */
export function hostKindLabel(kind: PhoneHostKind): string {
    if (kind === 'origin') return 'Origin';
    if (kind === 'configured') return 'Remote';
    return 'Added on this phone';
}

/**
 * The words a host says when it is not simply reachable. `otherVersion`: it refused this phone
 * for running another Kelpi version (wire-protocol.md compat item 22), which only updating fixes.
 */
export function hostReachability(status: ConnectionStatus, otherVersion = false): string {
    if (status === 'connected') return 'reachable';
    if (otherVersion) return 'different Kelpi version: update both';
    if (status === 'connecting') return 'connecting…';
    if (status === 'reconnecting') return 'reconnecting…';
    if (status === 'rejected') return 'refused';
    return 'unreachable';
}

export function HostDot(props: { readonly status: ConnectionStatus; readonly size?: number }): ReactElement {
    const size = props.size ?? 7;
    return (
        <span
            aria-hidden
            data-status={props.status}
            className="shrink-0 rounded-full"
            style={{ width: size, height: size, background: hostDotColor(props.status) }}
        />
    );
}

/**
 * A workspace's avatar: the kit's `Avatar` (`kit/Avatar.tsx`), under the name the older sheets
 * (Jump to…, New workspace) still import it by.
 */
export const WorkspaceAvatar = Avatar;

/** "2 waiting", in the waiting colour. */
export function WaitingBadge(props: { readonly children: ReactNode; readonly testID?: string }): ReactElement {
    return (
        <span
            data-testid={props.testID}
            className="shrink-0 whitespace-nowrap rounded-full px-2 py-[3px] text-[12px] font-semibold"
            style={{ background: phoneStyle.waitingBadge, color: tokens.textPrimary }}
        >
            {props.children}
        </span>
    );
}

/** The rounded tile a glyph sits in, at the head of a list row. */
export function GlyphTile(props: { readonly name: PhoneGlyphName; readonly size?: number; readonly tint?: string; readonly waiting?: boolean }): ReactElement {
    const size = props.size ?? 32;
    return (
        <span
            aria-hidden
            className="flex shrink-0 items-center justify-center"
            style={{
                width: size,
                height: size,
                borderRadius: Math.round(size * 0.29),
                background: props.waiting === true ? phoneStyle.waitingBadge : phoneStyle.well,
                color: props.tint ?? (props.waiting === true ? tokens.textPrimary : tokens.textSecondary)
            }}
        >
            <PhoneGlyph name={props.name} size={Math.round(size * 0.52)} />
        </span>
    );
}
