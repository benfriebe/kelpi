/**
 * Settings: a pushed screen (DESIGN.md §3.8, prototype `Settings.dc.html`), reached from the
 * Workspaces header and from a pane's ⋯ menu. Back goes to whatever pushed it.
 *
 *   Hosts                   every host: its reachability dot and a status line ("2 workspaces ·
 *                           1 waiting", "offline since 14:02", "never connected", "reconnecting…"),
 *                           Retry where it applies, and a tap for the host's sheet (its address,
 *                           kind, push state, version, and Remove for one this phone added). Then
 *                           Scan a Mac's code and Paste a link, which open the Add a Mac sheet, and
 *                           the line about the tailnet
 *   Notifications           `PhoneNotificationsSection.tsx`: push on or off, "When an agent
 *                           finishes", each host's registration, Send a test
 *   Terminal on this phone  `PhoneTerminalSection.tsx`: the phone's text size, the key bar, and
 *                           Key bar keys, which opens `PhoneKeyBarEditor.tsx` (each kind of
 *                           pane's middle, the customisable bar of 2026-12-05)
 *   More                    All settings (the desktop Settings as the phone sheet), Appearance
 *                           (that sheet, opened at its Appearance tab: the phone follows the Mac's
 *                           theme), About (this app's and each host's Kelpi version)
 *
 * The host's sheet, Key bar keys and About are Settings' own sheets, but they are entries in the shell's one
 * stack like every other sheet (`nav.ts`), so Back and the system's back gesture close them: the
 * shell hands down the open sheet's name and the verbs to open and close one.
 *
 * Not here: keep a host awake while an agent waits (the prototype's "Keep awake" switch). The
 * daemon has no power assertion to hold, so there is nothing for a switch to do yet.
 */

import { useMemo, useState, type ReactElement } from 'react';

import type { StorageLike } from '../../app/config';
import { tokens } from '../../chrome/tokens';
import type { PushDeviceState } from '../../pwa/push';
import type { PushStateStore } from '../../pwa/push-state';
import { needsYouOnHost, useWaitClock, type PhoneAttention } from '../attention';
import type { PhoneHostReading } from '../fleet';
import { PhoneGlyph, type PhoneGlyphName } from '../glyphs';
import { DEFAULT_FONT_SIZE, type KeyBarSet } from '../../terminal';
import { Card, Row, RowDivider, SectionLabel } from '../kit';
import { ORIGIN_HOST_KEY } from '../model';
import type { PushHostStatus, PushTestOutcome } from '../push-hosts';
import { phoneStyle } from '../style';
import { PHONE_SAFE_AREA } from '../ui';
import { hostAddress, hostCanRetry, hostFailedThisPage, hostState, hostStatusLine, useHostVersions, useHostsSeen, type PhoneHostState } from './host-status';
import { useFinishedAlerts } from './notify-prefs';
import { PhoneAboutSheet } from './PhoneAboutSheet';
import { PhoneHostDetailSheet } from './PhoneHostDetailSheet';
import { PhoneKeyBarEditor } from './PhoneKeyBarEditor';
import { PhoneNotificationsSection } from './PhoneNotificationsSection';
import { PhoneTerminalSection } from './PhoneTerminalSection';
import { HostStateDot, SettingsButton } from './parts';

/** Settings' own sheets, by the names they have in the shell's stack. */
export const PHONE_SETTINGS_SHEETS = ['settings-host', 'settings-about', 'settings-key-bar'] as const;
export type PhoneSettingsSheet = (typeof PHONE_SETTINGS_SHEETS)[number];

/** This phone's push, as the shell holds it (`pwa/push.ts`, `push-hosts.ts`). */
export interface PhoneSettingsPush {
    readonly state: PushDeviceState;
    readonly statuses: ReadonlyMap<string, PushHostStatus>;
    /** Call from the tap itself: it asks for the permission before anything else. */
    readonly onEnable: () => void;
    readonly onDisable: () => void;
    readonly onTest: () => Promise<readonly PushTestOutcome[]>;
}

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
    /** Each host's URL by key (a pairing URL, token and all: Settings shows and copies it without). */
    readonly hostURLs: ReadonlyMap<string, string>;
    readonly push: PhoneSettingsPush;
    /** The sheet open over the shell, by its stack name; Settings draws its own two. */
    readonly sheet: string | null;
    readonly onOpenSheet: (sheet: PhoneSettingsSheet) => void;
    readonly onCloseSheet: () => void;
    /** The desktop Settings, as the phone sheet. */
    readonly onAllSettings: () => void;
    /** The same, opened at its Appearance tab. */
    readonly onAppearance: () => void;
    /** The size the phone's terminals draw at when it has none of its own: the Mac's. */
    readonly macFontSize?: number | undefined;
    /**
     * The key bar set Key bar keys opens at: the kind of the pane Settings was opened over (its
     * ⋯ menu), or Claude Code from the Workspaces root.
     */
    readonly keyBarSet?: KeyBarSet | undefined;
    /** Test seams: where the phone remembers its choices, the worker's record, the clipboard. */
    readonly storage?: StorageLike | null | undefined;
    readonly pushStateStore?: PushStateStore | null | undefined;
    readonly writeClipboard?: ((text: string) => Promise<void>) | undefined;
}

interface HostLine {
    readonly reading: PhoneHostReading;
    readonly state: PhoneHostState;
    readonly line: string;
    readonly waiting: number;
}

function Chevron(): ReactElement {
    return (
        <span className="flex shrink-0" style={{ color: tokens.textTertiary }}>
            <PhoneGlyph name="chevron-right" size={16} weight={2.4} />
        </span>
    );
}

function Leading(props: { readonly name: PhoneGlyphName }): ReactElement {
    return (
        <span aria-hidden className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px]" style={{ background: phoneStyle.well, color: tokens.textSecondary }}>
            <PhoneGlyph name={props.name} size={18} />
        </span>
    );
}

/** "6 workspaces · 3 waiting", with only what waits in the needs-you colour. */
function WaitingLine(props: { readonly line: string }): ReactElement {
    const at = props.line.lastIndexOf(' · ');
    if (at < 0) return <span style={{ color: phoneStyle.needsYou }}>{props.line}</span>;
    return (
        <>
            {props.line.slice(0, at + 3)}
            <span style={{ color: phoneStyle.needsYou }}>{props.line.slice(at + 3)}</span>
        </>
    );
}

function HostRow(props: { readonly host: HostLine; readonly onOpen: () => void; readonly onRetry: () => void }): ReactElement {
    const { reading, state, line, waiting } = props.host;
    const { host, connection } = reading;
    const reachable = connection === 'connected';
    const retry = hostCanRetry(reading);
    return (
        <div
            data-testid={`phone-host-${host.key}`}
            data-host-kind={host.kind}
            data-status={connection}
            data-host-state={state}
            className="flex min-h-[58px] items-center gap-2 pr-[14px]"
        >
            <button
                type="button"
                data-testid={`phone-host-open-${host.key}`}
                aria-label={`${host.name}, ${line}`}
                className="flex min-w-0 flex-1 items-center gap-3 self-stretch pl-[14px] text-left"
                style={{ color: tokens.textPrimary, opacity: reachable ? 1 : 0.8 }}
                onClick={props.onOpen}
            >
                <HostStateDot connected={reachable} />
                <span className="flex min-w-0 flex-1 flex-col gap-[2px] py-2">
                    <span className="truncate text-[15.5px] font-semibold leading-tight">{host.name}</span>
                    <span data-testid={`phone-host-summary-${host.key}`} className="truncate text-[12.5px]" style={{ color: tokens.textSecondary }}>
                        {state === 'connected' && waiting > 0 ? <WaitingLine line={line} /> : line}
                    </span>
                </span>
                {retry ? null : <Chevron />}
            </button>
            {retry ? (
                <SettingsButton testID={`phone-host-retry-${host.key}`} size="small" ariaLabel={`Retry ${host.name}`} onClick={props.onRetry}>
                    Retry
                </SettingsButton>
            ) : null}
        </div>
    );
}

export function PhoneSettings(props: PhoneSettingsProps): ReactElement {
    const now = useWaitClock();
    const seen = useHostsSeen(props.storage);
    const [finished, setFinished] = useFinishedAlerts(props.storage, props.pushStateStore);
    const fleetHosts = useMemo(() => props.fleet.map((reading) => reading.host), [props.fleet]);
    const versions = useHostVersions(fleetHosts);
    /** The host whose sheet is open (or was last). */
    const [shownHost, setShownHost] = useState<string | null>(null);

    const hosts: readonly HostLine[] = props.fleet.map((reading) => {
        const seenAt = seen.get(reading.host.key);
        // Needs you, as the Inbox's badge counts it: a finished turn is not "waiting" on the person.
        const waiting = needsYouOnHost(props.attention, reading.host.key);
        const state = hostState(reading, seenAt, now, hostFailedThisPage(reading.host.key));
        return { reading, state, waiting, line: hostStatusLine(state, { workspaces: reading.workspaces.length, waiting, seenAt, now }) };
    });
    const originName = props.fleet.find((reading) => reading.host.kind === 'origin')?.host.name ?? 'the Mac';
    const detail = shownHost === null ? undefined : hosts.find((entry) => entry.reading.host.key === shownHost);
    const detailURL = detail === undefined ? undefined : props.hostURLs.get(detail.reading.host.key);

    const openHost = (hostKey: string): void => {
        setShownHost(hostKey);
        props.onOpenSheet('settings-host');
    };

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
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" style={{ paddingBottom: `calc(${PHONE_SAFE_AREA.bottom} + 24px)` }}>
                <h1 className="m-0 px-[18px] pt-[2px] pb-[6px] text-[30px] font-bold tracking-[-0.02em]">Settings</h1>

                <SectionLabel as="h2">Hosts</SectionLabel>
                <div className="mx-3">
                    <Card variant="group" testID="phone-settings-hosts">
                        {hosts.map((entry, index) => (
                            <div key={entry.reading.host.key}>
                                {index === 0 ? null : <RowDivider />}
                                <HostRow host={entry} onOpen={() => openHost(entry.reading.host.key)} onRetry={() => props.onRetryHost(entry.reading.host.key)} />
                            </div>
                        ))}
                    </Card>
                </div>
                <div className="grid grid-cols-2 gap-2 px-3 pt-[10px]">
                    <SettingsButton testID="phone-settings-scan" tone="primary" onClick={props.onScanHost}>
                        <PhoneGlyph name="qr" size={18} weight={2} />
                        Scan a Mac's code
                    </SettingsButton>
                    <SettingsButton testID="phone-settings-paste" onClick={props.onPasteHost}>
                        Paste a link
                    </SettingsButton>
                </div>
                <p data-testid="phone-settings-tailnet" className="m-0 px-5 pt-[10px] text-[12.5px] leading-[1.45]" style={{ color: tokens.textTertiary }}>
                    Kelpi talks to your Macs directly over your tailnet. Nothing goes through a server.
                </p>

                <PhoneNotificationsSection
                    state={props.push.state}
                    hosts={fleetHosts}
                    statuses={props.push.statuses}
                    onEnable={props.push.onEnable}
                    onDisable={props.push.onDisable}
                    onTest={props.push.onTest}
                    finished={finished}
                    onFinished={setFinished}
                />

                {/* The phone's terminal text size and key bar (B3's stores, filled at integration). */}
                <PhoneTerminalSection
                    macFontSize={props.macFontSize ?? DEFAULT_FONT_SIZE}
                    originName={originName}
                    onEditKeyBar={() => props.onOpenSheet('settings-key-bar')}
                />

                <SectionLabel as="h2">More</SectionLabel>
                <div className="mx-3">
                    <Card variant="group">
                        <Row
                            testID="phone-settings-all"
                            onClick={props.onAllSettings}
                            leading={<Leading name="gear" />}
                            title="All settings"
                            subtitle="The full settings, as on the Mac"
                            trailing={<Chevron />}
                        />
                        <RowDivider />
                        <Row
                            testID="phone-settings-appearance"
                            onClick={props.onAppearance}
                            leading={<Leading name="sliders" />}
                            title="Appearance"
                            subtitle={`Follows ${originName}'s theme`}
                            trailing={<Chevron />}
                        />
                        <RowDivider />
                        <Row
                            testID="phone-settings-about"
                            onClick={() => props.onOpenSheet('settings-about')}
                            leading={<Leading name="server" />}
                            title="About"
                            subtitle={versions.has(ORIGIN_HOST_KEY) ? `Kelpi ${versions.get(ORIGIN_HOST_KEY) ?? ''}` : 'Kelpi on this phone and each host'}
                            trailing={<Chevron />}
                        />
                    </Card>
                </div>
            </div>

            <PhoneHostDetailSheet
                open={props.sheet === 'settings-host' && detail !== undefined}
                reading={detail?.reading ?? null}
                state={detail?.state ?? 'connected'}
                statusLine={detail?.line ?? ''}
                address={detail === undefined ? null : detailURL === undefined ? null : hostAddress(detailURL)}
                originName={originName}
                pushStatus={detail === undefined ? undefined : props.push.statuses.get(detail.reading.host.key)}
                version={detail === undefined ? null : (versions.get(detail.reading.host.key) ?? null)}
                onRetry={() => {
                    if (detail !== undefined) props.onRetryHost(detail.reading.host.key);
                }}
                onRemove={() => {
                    if (detail === undefined) return;
                    const key = detail.reading.host.key;
                    props.onCloseSheet();
                    props.onRemoveHost(key);
                }}
                onClose={props.onCloseSheet}
                writeClipboard={props.writeClipboard}
            />
            <PhoneAboutSheet open={props.sheet === 'settings-about'} fleet={props.fleet} versions={versions} originName={originName} onClose={props.onCloseSheet} />
            <PhoneKeyBarEditor open={props.sheet === 'settings-key-bar'} initialSet={props.keyBarSet} onClose={props.onCloseSheet} />
        </div>
    );
}
