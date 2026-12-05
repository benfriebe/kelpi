/**
 * "Attach to…": where photos shared to Kelpi from another app go (CHAT-VIEW.md §5.5, Android's
 * share sheet). The photos across the top, then the agent panes that take photos, the ones
 * waiting for the person first and the pane last opened on this phone next; a tap lands in that
 * pane's session with the photos as chips over its composer, already uploading.
 *
 * Also the one place a share that never arrived is explained: the worker could not keep the
 * photos (`#kelpi-share=failed`), so the sheet says so instead of showing nothing.
 */

import { useEffect, useMemo, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { Row, Sheet, StatusDot, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';

export interface ShareTarget {
    readonly hostKey: string;
    readonly hostName: string;
    readonly workspaceID: string;
    readonly workspaceName: string;
    readonly paneID: string;
    /** "Claude · Map the north block", "Codex". */
    readonly title: string;
    readonly waiting: boolean;
    readonly last: boolean;
    /** Its dot: working, waiting (finished, your turn) or idle. */
    readonly status: PhoneStatusKind;
}

/** Waiting first, then the pane last opened, then the rest as the fleet lists them. */
export function orderShareTargets(targets: readonly ShareTarget[]): readonly ShareTarget[] {
    const rank = (target: ShareTarget): number => (target.waiting ? 0 : target.last ? 1 : 2);
    return targets
        .map((target, index) => ({ target, index }))
        .sort((a, b) => rank(a.target) - rank(b.target) || a.index - b.index)
        .map((entry) => entry.target);
}

function Previews(props: { readonly photos: readonly Blob[] }): ReactElement | null {
    const urls = useMemo(() => props.photos.map((photo) => URL.createObjectURL(photo)), [props.photos]);
    useEffect(() => () => urls.forEach((url) => URL.revokeObjectURL(url)), [urls]);
    if (urls.length === 0) return null;
    return (
        <div data-testid="phone-share-previews" className="flex gap-2 overflow-x-auto px-[14px] pt-1 pb-3" style={{ scrollbarWidth: 'none' }}>
            {urls.map((url, index) => (
                <img
                    key={url}
                    src={url}
                    alt={`Shared photo ${String(index + 1)}`}
                    className="h-[64px] w-[64px] shrink-0 rounded-[12px] object-cover"
                    style={{ border: `1px solid ${phoneStyle.raisedBorder}`, background: phoneStyle.well }}
                />
            ))}
        </div>
    );
}

export interface PhoneShareSheetProps {
    readonly open: boolean;
    readonly photos: readonly Blob[];
    readonly targets: readonly ShareTarget[];
    /** The hosts have not all been heard from yet: an empty list may still fill. */
    readonly looking: boolean;
    /** The worker could not keep a share. */
    readonly failed: boolean;
    readonly hostCount: number;
    readonly onPick: (target: ShareTarget) => void;
    readonly onClose: () => void;
}

export function PhoneShareSheet(props: PhoneShareSheetProps): ReactElement | null {
    const ordered = orderShareTargets(props.targets);
    const count = props.photos.length;
    const title = props.failed && count === 0 ? 'Shared photos' : count === 1 ? 'Attach 1 photo to…' : `Attach ${String(count)} photos to…`;
    return (
        <Sheet
            open={props.open}
            label={title}
            testID="phone-share-sheet"
            onClose={props.onClose}
            detent="medium"
            header={<span className="truncate text-[16px] font-semibold">{title}</span>}
        >
            {props.failed ? (
                <p data-testid="phone-share-failed" className="m-0 px-[14px] pb-3 text-[14px] leading-[19px]" style={{ color: tokens.textSecondary }}>
                    Kelpi couldn't keep the photos that were shared. Open Kelpi once, then share them again.
                </p>
            ) : null}
            <Previews photos={props.photos} />
            {count === 0 ? null : ordered.length === 0 ? (
                <p data-testid="phone-share-empty" className="m-0 px-[14px] pb-4 text-[14px] leading-[19px]" style={{ color: tokens.textSecondary }}>
                    {props.looking ? 'Looking for agent panes…' : 'No Claude Code or Codex pane is open on a host this phone can reach. Start one, then share again.'}
                </p>
            ) : (
                <div role="list" aria-label="Agent panes" className="flex flex-col pb-2">
                    {ordered.map((target) => (
                        <div role="listitem" key={`${target.hostKey}/${target.paneID}`}>
                            <Row
                                testID="phone-share-target"
                                dataAttributes={{ 'data-pane-id': target.paneID, 'data-host': target.hostKey, 'data-waiting': String(target.waiting) }}
                                leading={<StatusDot kind={target.status} />}
                                // The workspace first, as the Inbox names a pane; the agent and its task under it.
                                title={target.workspaceName}
                                subtitle={[target.title, props.hostCount > 1 ? target.hostName : ''].filter((part) => part !== '').join(' · ')}
                                trailing={
                                    target.waiting || target.last ? (
                                        <span className="shrink-0 text-[12.5px]" style={{ color: target.waiting ? phoneStyle.needsYou : tokens.textSecondary }}>
                                            {target.waiting ? 'Waiting' : 'Last opened'}
                                        </span>
                                    ) : undefined
                                }
                                onClick={() => props.onPick(target)}
                            />
                        </div>
                    ))}
                </div>
            )}
        </Sheet>
    );
}
