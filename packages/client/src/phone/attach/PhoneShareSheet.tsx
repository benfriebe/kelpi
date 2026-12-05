/**
 * "Attach to…": where photos and files shared to Kelpi from another app go (CHAT-VIEW.md §5.5,
 * Android's share sheet; task T9). What was shared across the top (a photo's picture, a file's
 * icon and name), then the agent panes that take attachments, the ones waiting for the person
 * first and the pane last opened on this phone next; a tap lands in that pane's session with them
 * as chips over its composer, already uploading.
 *
 * Also the one place a share that never arrived is explained: the worker could not keep what was
 * shared (`#kelpi-share=failed`), so the sheet says so instead of showing nothing.
 */

import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { Row, Sheet, StatusDot, type PhoneStatusKind } from '../kit';
import { phoneStyle } from '../style';
import { FileKindTile } from './FileKindTile';
import { attachFileKind, looksLikeImage } from './kinds';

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

/** A shared file's name, as the other app gave it. */
function nameOf(file: Blob): string {
    const name = (file as { name?: unknown }).name;
    return typeof name === 'string' ? name : '';
}

/**
 * "Attach 3 photos to…", "Attach 1 file to…", "Attach 2 photos and 1 file to…": what was shared,
 * by what the pane will get. An image counts as a photo (one the phone cannot open still goes, as
 * a file, but the person shared a picture).
 */
export function shareSheetTitle(files: readonly Blob[], failed: boolean): string {
    if (files.length === 0) return failed ? 'Shared files' : 'Attach to…';
    const photos = files.filter((file) => looksLikeImage({ name: nameOf(file), type: file.type })).length;
    const others = files.length - photos;
    const count = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;
    if (others === 0) return `Attach ${count(photos, 'photo')} to…`;
    if (photos === 0) return `Attach ${count(others, 'file')} to…`;
    return `Attach ${count(photos, 'photo')} and ${count(others, 'file')} to…`;
}

/** A shared picture, or its file's tile where it will not draw here (a HEIC on most phones). */
function PhotoPreview(props: { readonly file: Blob; readonly index: number }): ReactElement {
    const url = useMemo(() => URL.createObjectURL(props.file), [props.file]);
    useEffect(() => () => URL.revokeObjectURL(url), [url]);
    const [broken, setBroken] = useState(false);
    if (broken) return <FilePreview file={props.file} />;
    return (
        <img
            src={url}
            alt={`Shared photo ${String(props.index + 1)}`}
            data-share-kind="photo"
            className="h-[64px] w-[64px] shrink-0 rounded-[12px] object-cover"
            style={{ border: `1px solid ${phoneStyle.raisedBorder}`, background: phoneStyle.well }}
            onError={() => setBroken(true)}
        />
    );
}

/** A shared file: its kind's tile and its name. */
function FilePreview(props: { readonly file: Blob }): ReactElement {
    const name = nameOf(props.file);
    return (
        <span
            role="img"
            aria-label={`Shared file ${name}`}
            data-share-kind="file"
            className="flex h-[64px] w-[132px] shrink-0 items-center gap-2 rounded-[12px] px-[8px]"
            style={{ border: `1px solid ${phoneStyle.raisedBorder}`, background: phoneStyle.well }}
        >
            <FileKindTile kind={attachFileKind(name, props.file.type)} size={32} />
            <span className="line-clamp-2 min-w-0 text-[12.5px] leading-[16px] break-all" style={{ color: tokens.textPrimary }}>
                {name}
            </span>
        </span>
    );
}

function Previews(props: { readonly files: readonly Blob[] }): ReactElement | null {
    if (props.files.length === 0) return null;
    return (
        <div data-testid="phone-share-previews" className="flex gap-2 overflow-x-auto px-[14px] pt-1 pb-3" style={{ scrollbarWidth: 'none' }}>
            {props.files.map((file, index) =>
                looksLikeImage({ name: nameOf(file), type: file.type }) ? <PhotoPreview key={index} file={file} index={index} /> : <FilePreview key={index} file={file} />
            )}
        </div>
    );
}

export interface PhoneShareSheetProps {
    readonly open: boolean;
    readonly files: readonly Blob[];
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
    const count = props.files.length;
    const title = shareSheetTitle(props.files, props.failed);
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
                    Kelpi couldn't keep what was shared. Open Kelpi once, then share it again.
                </p>
            ) : null}
            <Previews files={props.files} />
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
