/**
 * Settings: a pushed screen (DESIGN.md §3.8, prototype `Settings`), reached from the Workspaces
 * header and from a pane's ⋯ menu. Back goes to whatever pushed it.
 *
 *   Hosts          every host with its reachability and what waits there; Retry for one out of
 *                  reach, Remove (with a second tap) for one this phone added; then Scan a Mac's
 *                  code and Paste a link, which open today's Add host sheets
 *   Notifications  one row, opening today's Notifications sheet
 *   All settings   the full settings, as on the Mac (the desktop overlay, drawn as a phone sheet)
 *
 * This is the plain first cut the shell needs (task A1): it is where host management lives now
 * that the old picker is gone. B5 builds it to the full design (keep awake, the notification rules,
 * the terminal's text size and key bar) and owns this file.
 */

import { useState, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph } from '../glyphs';
import { Card, Row, RowDivider, SectionLabel } from '../kit';
import { HostDot, hostKindLabel, hostReachability } from '../parts';
import { phoneStyle } from '../style';
import { PHONE_SAFE_AREA } from '../ui';

export interface PhoneSettingsProps {
    readonly fleet: readonly PhoneHostReading[];
    readonly attention: PhoneAttention;
    /** What Back says it goes to: "Workspaces", or the pane the ⋯ menu was opened on. */
    readonly backLabel: string;
    readonly onBack: () => void;
    readonly onRetryHost: (hostKey: string) => void;
    readonly onRemoveHost: (hostKey: string) => void;
    readonly onScanHost: () => void;
    readonly onPasteHost: () => void;
    readonly onNotifications: () => void;
    readonly notificationsOn: boolean;
    readonly onAllSettings: () => void;
}

function plural(count: number, one: string): string {
    return `${String(count)} ${one}${count === 1 ? '' : 's'}`;
}

function HostRow(props: { readonly reading: PhoneHostReading; readonly waiting: number; readonly onRetry: () => void; readonly onRemove: () => void }): ReactElement {
    const { host, connection, known, workspaces } = props.reading;
    // Forgetting a host drops its pairing from this phone, so it takes a second, deliberate tap.
    const [confirming, setConfirming] = useState(false);
    const reachable = connection === 'connected';
    const parts = [
        hostKindLabel(host.kind),
        reachable && known ? plural(workspaces.length, 'workspace') : hostReachability(connection, props.reading.otherVersion),
        props.waiting > 0 ? `${String(props.waiting)} waiting` : null
    ].filter((part) => part !== null);
    const button = 'h-[34px] shrink-0 rounded-[11px] border px-3 text-[13px] font-semibold';
    return (
        <div
            data-testid={`phone-host-${host.key}`}
            data-host-kind={host.kind}
            data-status={connection}
            className="flex min-h-[56px] items-center gap-3 px-[14px]"
            style={{ opacity: reachable ? 1 : 0.8 }}
        >
            <HostDot status={connection} size={8} />
            <span className="flex min-w-0 flex-1 flex-col py-2">
                <span className="truncate text-[15.5px] font-semibold">{host.name}</span>
                <span className="truncate text-[12.5px]" style={{ color: props.waiting > 0 ? phoneStyle.needsYou : tokens.textSecondary }} data-testid={`phone-host-summary-${host.key}`}>
                    {parts.join(' · ')}
                </span>
            </span>
            {connection === 'closed' || connection === 'rejected' ? (
                <button type="button" data-testid={`phone-host-retry-${host.key}`} className={button} style={{ borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary }} onClick={props.onRetry}>
                    Retry
                </button>
            ) : null}
            {!host.removable ? null : confirming ? (
                <button
                    type="button"
                    data-testid={`phone-host-remove-confirm-${host.key}`}
                    aria-label={`Forget ${host.name} on this phone`}
                    className={button}
                    style={{ color: '#FFFFFF', background: '#C9393E', borderColor: '#C9393E' }}
                    onClick={() => {
                        setConfirming(false);
                        props.onRemove();
                    }}
                >
                    Remove
                </button>
            ) : (
                <button
                    type="button"
                    data-testid={`phone-host-remove-${host.key}`}
                    aria-label={`Remove ${host.name}`}
                    className="flex h-[44px] w-[44px] shrink-0 items-center justify-center"
                    style={{ color: tokens.textTertiary }}
                    onClick={() => setConfirming(true)}
                >
                    <PhoneGlyph name="x" size={16} />
                </button>
            )}
        </div>
    );
}

export function PhoneSettings(props: PhoneSettingsProps): ReactElement {
    const chevron = (
        <span className="flex shrink-0" style={{ color: tokens.textTertiary }}>
            <PhoneGlyph name="chevron-right" size={16} weight={2.4} />
        </span>
    );
    return (
        <div data-testid="phone-settings" className="flex h-full min-h-0 flex-col" style={{ background: tokens.windowBackground, color: tokens.textPrimary }}>
            <div className="flex h-[44px] shrink-0 items-center px-2" style={{ marginTop: `max(${PHONE_SAFE_AREA.top}, 8px)` }}>
                <button
                    type="button"
                    data-testid="phone-settings-back"
                    aria-label={`Back to ${props.backLabel}`}
                    className="flex h-[44px] min-w-[44px] items-center gap-[2px] pr-2 text-[16px]"
                    style={{ color: tokens.accent }}
                    onClick={props.onBack}
                >
                    <PhoneGlyph name="chevron-left" size={22} weight={2.2} />
                    <span className="max-w-[220px] truncate">{props.backLabel}</span>
                </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-8" style={{ paddingBottom: `calc(${PHONE_SAFE_AREA.bottom} + 24px)` }}>
                <h1 className="m-0 px-[18px] pt-[2px] pb-[6px] text-[30px] font-bold tracking-[-0.02em]">Settings</h1>

                <SectionLabel as="h2">Hosts</SectionLabel>
                <div className="mx-3">
                    <Card variant="group" testID="phone-settings-hosts">
                        {props.fleet.map((reading, index) => (
                            <div key={reading.host.key}>
                                {index === 0 ? null : <RowDivider />}
                                <HostRow
                                    reading={reading}
                                    waiting={props.attention.waitingByHost.get(reading.host.key) ?? 0}
                                    onRetry={() => props.onRetryHost(reading.host.key)}
                                    onRemove={() => props.onRemoveHost(reading.host.key)}
                                />
                            </div>
                        ))}
                    </Card>
                </div>
                <div className="grid grid-cols-2 gap-2 px-3 pt-[10px]">
                    <button
                        type="button"
                        data-testid="phone-settings-scan"
                        className="flex h-[46px] items-center justify-center gap-2 rounded-[13px] text-[14.5px] font-semibold"
                        style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                        onClick={props.onScanHost}
                    >
                        <PhoneGlyph name="qr" size={18} weight={2} />
                        Scan a Mac's code
                    </button>
                    <button
                        type="button"
                        data-testid="phone-settings-paste"
                        className="flex h-[46px] items-center justify-center gap-2 rounded-[13px] border text-[14.5px] font-semibold"
                        style={{ background: phoneStyle.raised, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary }}
                        onClick={props.onPasteHost}
                    >
                        Paste a link
                    </button>
                </div>
                <p className="m-0 px-5 pt-[10px] text-[12.5px] leading-[1.45]" style={{ color: tokens.textTertiary }}>
                    Kelpi talks to your Macs directly over your tailnet. Nothing goes through a server.
                </p>

                <SectionLabel as="h2">Notifications</SectionLabel>
                <div className="mx-3">
                    <Card variant="group">
                        <Row
                            testID="phone-settings-notifications"
                            onClick={props.onNotifications}
                            leading={
                                <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                                    <PhoneGlyph name="bell" size={19} />
                                </span>
                            }
                            title="Notifications"
                            subtitle="When an agent needs you, on this phone"
                            trailing={
                                <span className="flex shrink-0 items-center gap-2 text-[14px]" style={{ color: tokens.textSecondary }}>
                                    {props.notificationsOn ? 'On' : 'Off'}
                                    {chevron}
                                </span>
                            }
                        />
                    </Card>
                </div>

                <SectionLabel as="h2">More</SectionLabel>
                <div className="mx-3">
                    <Card variant="group">
                        <Row
                            testID="phone-settings-all"
                            onClick={props.onAllSettings}
                            leading={
                                <span className="flex shrink-0" style={{ color: tokens.textSecondary }}>
                                    <PhoneGlyph name="gear" size={19} />
                                </span>
                            }
                            title="All settings"
                            subtitle="The full settings, as on the Mac"
                            trailing={chevron}
                        />
                    </Card>
                </div>
            </div>
        </div>
    );
}
