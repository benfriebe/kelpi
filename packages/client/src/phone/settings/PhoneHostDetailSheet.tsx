/**
 * One host, from a tap on its row in Settings: its name and state, its address (with Copy), what
 * kind of host it is, whether it pushes to this phone, its Kelpi version, and Remove for a host
 * this phone added (DESIGN.md §3.8).
 *
 * Remove takes a second tap: it forgets the host's pairing on this phone, and the token cannot be
 * shown again on the Mac, so getting it back means pairing again. The origin is the Mac the app
 * came from and a configured host is the origin's to list, so neither offers Remove; each says
 * where it is removed instead.
 */

import { useEffect, useState, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { Card, RowDivider, Sheet } from '../kit';
import type { PushHostStatus } from '../push-hosts';
import type { PhoneHostReading } from '../fleet';
import { hostCanRetry, hostKindWords, type PhoneHostState } from './host-status';
import { HostStateDot, InfoRow, SETTINGS_DANGER, SettingsButton, SettingsNote } from './parts';
import { pushStatusWords } from './PhoneNotificationsSection';

export interface PhoneHostDetailSheetProps {
    readonly open: boolean;
    readonly reading: PhoneHostReading | null;
    readonly state: PhoneHostState;
    /** The row's status line, word for word. */
    readonly statusLine: string;
    /** The host's address, token taken out; null when it is not known. */
    readonly address: string | null;
    readonly originName: string;
    /** This host's push registration (`off` while push is off on this phone). */
    readonly pushStatus: PushHostStatus | undefined;
    readonly version: string | null;
    readonly onRetry: () => void;
    readonly onRemove: () => void;
    readonly onClose: () => void;
    /** Injected for tests; the app writes `navigator.clipboard`. */
    readonly writeClipboard?: ((text: string) => Promise<void>) | undefined;
}

async function defaultWriteClipboard(text: string): Promise<void> {
    const clipboard = (globalThis as { navigator?: { clipboard?: { writeText?: (text: string) => Promise<void> } } }).navigator?.clipboard;
    if (clipboard?.writeText === undefined) throw new Error('clipboard unavailable');
    await clipboard.writeText(text);
}

export function PhoneHostDetailSheet(props: PhoneHostDetailSheetProps): ReactElement | null {
    const [confirming, setConfirming] = useState(false);
    const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
    const key = props.reading?.host.key ?? null;

    // Every opening starts plain: no half-made removal, no stale "Copied".
    useEffect(() => {
        setConfirming(false);
        setCopied(null);
    }, [props.open, key]);

    const reading = props.reading;
    if (reading === null) return null;
    const { host } = reading;
    const push = pushStatusWords(props.pushStatus);

    const copy = (): void => {
        if (props.address === null) return;
        (props.writeClipboard ?? defaultWriteClipboard)(props.address).then(
            () => setCopied('copied'),
            () => setCopied('failed')
        );
    };

    return (
        <Sheet
            open={props.open}
            label={host.name}
            testID="phone-host-detail"
            detent="fit"
            onClose={props.onClose}
            header={
                <span className="flex min-w-0 items-center gap-[10px]">
                    <HostStateDot connected={reading.connection === 'connected'} size={10} />
                    <span data-testid="phone-host-detail-name" className="truncate text-[18px] font-bold tracking-[-0.01em]">
                        {host.name}
                    </span>
                </span>
            }
        >
            <div data-host-key={host.key} data-host-state={props.state} className="flex flex-col pb-4">
                <div className="mx-3">
                    <Card variant="group">
                        <InfoRow
                            testID="phone-host-detail-status"
                            title="Status"
                            subtitle={props.state === 'connected' ? `Connected · ${props.statusLine}` : props.statusLine}
                            trailing={
                                hostCanRetry(reading) ? (
                                    <SettingsButton testID="phone-host-detail-retry" size="small" onClick={props.onRetry}>
                                        Retry
                                    </SettingsButton>
                                ) : null
                            }
                        />
                        <RowDivider />
                        <InfoRow
                            testID="phone-host-detail-address"
                            title="Address"
                            subtitle={props.address ?? 'Not known'}
                            wrap
                            trailing={
                                props.address === null ? null : (
                                    <SettingsButton testID="phone-host-copy" size="small" ariaLabel={`Copy ${host.name}'s address`} onClick={copy}>
                                        {copied === 'copied' ? 'Copied' : 'Copy'}
                                    </SettingsButton>
                                )
                            }
                        />
                        <RowDivider />
                        <InfoRow testID="phone-host-detail-kind" title="Kind" subtitle={hostKindWords(host.kind, props.originName)} />
                        <RowDivider />
                        <InfoRow testID="phone-host-detail-push" title="Notifications" subtitle={push.text} subtitleColor={push.color} wrap />
                        <RowDivider />
                        <InfoRow testID="phone-host-detail-version" title="Kelpi" subtitle={props.version ?? 'Known once it connects'} />
                    </Card>
                </div>
                {copied === 'failed' ? (
                    <SettingsNote testID="phone-host-copy-failed" color={SETTINGS_DANGER} role="alert">
                        The clipboard could not be written. Press and hold the address to copy it.
                    </SettingsNote>
                ) : null}
                <SettingsNote>The token that pairs this phone stays on this phone; the address above leaves it out.</SettingsNote>
                {host.removable ? (
                    confirming ? (
                        <div className="flex flex-col gap-2 px-3 pt-[14px]">
                            <span className="px-2 text-[13.5px] leading-[1.4]" style={{ color: tokens.textPrimary }}>
                                Forget {host.name} on this phone? It stops sending notifications here, and adding it back takes a new pairing link from that Mac.
                            </span>
                            <div className="grid grid-cols-2 gap-2">
                                <SettingsButton testID="phone-host-remove-cancel" onClick={() => setConfirming(false)}>
                                    Cancel
                                </SettingsButton>
                                <SettingsButton
                                    testID={`phone-host-remove-confirm-${host.key}`}
                                    tone="danger-fill"
                                    ariaLabel={`Forget ${host.name} on this phone`}
                                    onClick={() => {
                                        setConfirming(false);
                                        props.onRemove();
                                    }}
                                >
                                    Remove
                                </SettingsButton>
                            </div>
                        </div>
                    ) : (
                        <div className="px-3 pt-[14px]">
                            <SettingsButton testID={`phone-host-remove-${host.key}`} tone="danger" className="w-full" ariaLabel={`Remove ${host.name}`} onClick={() => setConfirming(true)}>
                                Remove from this phone
                            </SettingsButton>
                        </div>
                    )
                ) : (
                    <SettingsNote testID="phone-host-detail-fixed">
                        {host.kind === 'origin'
                            ? 'This is the Mac Kelpi was opened from, so it stays in the list.'
                            : `To remove it, take it out of ${props.originName}'s settings (Settings ▸ Remote).`}
                    </SettingsNote>
                )}
            </div>
        </Sheet>
    );
}
