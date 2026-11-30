/**
 * Settings' Notifications (agent-lifecycle.md §7.8, docs/phone-ui.md "Notifications"; DESIGN.md
 * §3.8 and D5): what used to be the Notifications sheet, folded into the screen.
 *
 *   When an agent needs you   push on or off for this phone. Turning it on asks for the permission
 *                             inside the tap, as Safari requires
 *   When an agent finishes    off unless turned on: a finished turn then arrives quietly
 *                             (`notify-prefs.ts`, `pwa/sw-state.ts`)
 *   each host                 whether it will push here, and what a test from it did
 *   Send a test               one from every host that is on
 *
 * It says what to do when push cannot work here rather than hiding: on an iPhone the answer is
 * almost always "add Kelpi to the Home Screen first", and a missing switch would leave the person
 * looking for a setting that does not exist yet.
 */

import { useState, type ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { PushDeviceState } from '../../pwa/push';
import { Card, RowDivider, SectionLabel } from '../kit';
import type { PhoneHostModel } from '../model';
import type { PushHostStatus, PushTestOutcome } from '../push-hosts';
import { InfoRow, SETTINGS_DANGER, SettingsButton, SettingsNote, Switch } from './parts';

export interface PhoneNotificationsSectionProps {
    readonly state: PushDeviceState;
    readonly hosts: readonly PhoneHostModel[];
    readonly statuses: ReadonlyMap<string, PushHostStatus>;
    /** Call from the tap itself: it asks for the permission before anything else. */
    readonly onEnable: () => void;
    readonly onDisable: () => void;
    readonly onTest: () => Promise<readonly PushTestOutcome[]>;
    /** "When an agent finishes": alert for a finished turn too. */
    readonly finished: boolean;
    readonly onFinished: (on: boolean) => void;
}

/** Why push cannot work here, in words that say what to do. */
export function pushUnavailableText(availability: PushDeviceState['availability']): string | null {
    switch (availability) {
        case 'install-first':
            return 'On an iPhone, notifications need Kelpi on your Home Screen. In Safari, tap Share, then Add to Home Screen. Open Kelpi from the Home Screen and come back here.';
        case 'insecure':
            return 'Notifications need a secure connection. Open Kelpi at its https:// address (kelpid url --tailnet prints it).';
        case 'unsupported':
            return "This browser can't receive push notifications.";
        case 'available':
            return null;
    }
}

/** One host's push state, in words and a colour (also the host sheet's Notifications row). */
export function pushStatusWords(status: PushHostStatus | undefined): { readonly text: string; readonly color: string } {
    switch (status?.state) {
        case 'on':
            return { text: 'On', color: tokens.statusRunning };
        case 'registering':
            return { text: 'Setting up…', color: tokens.textSecondary };
        case 'waiting':
        case undefined:
            return { text: 'Waiting to connect', color: tokens.textSecondary };
        case 'error':
            return { text: status.message, color: SETTINGS_DANGER };
        case 'off':
            return { text: 'Off on this phone', color: tokens.textSecondary };
    }
}

/** Push is on here: wanted, and the browser subscription exists. */
export function pushIsOn(state: PushDeviceState): boolean {
    return state.wanted && state.registration !== null;
}

export function PhoneNotificationsSection(props: PhoneNotificationsSectionProps): ReactElement {
    const { state } = props;
    // What the last test said, per host; a host's state change makes it old news.
    const [tests, setTests] = useState<ReadonlyMap<string, PushTestOutcome> | null>(null);
    const [testing, setTesting] = useState(false);

    const unavailable = pushUnavailableText(state.availability);
    const on = pushIsOn(state);
    const anyHostOn = props.hosts.some((host) => props.statuses.get(host.key)?.state === 'on');

    const test = (): void => {
        setTesting(true);
        props.onTest().then(
            (outcomes) => {
                setTests(new Map(outcomes.map((outcome) => [outcome.hostKey, outcome] as const)));
                setTesting(false);
            },
            () => setTesting(false)
        );
    };

    return (
        <section data-testid="phone-notifications" data-push-on={on ? 'true' : 'false'} aria-label="Notifications">
            <SectionLabel as="h2">Notifications</SectionLabel>
            <div className="mx-3">
                <Card variant="group">
                    {unavailable !== null ? (
                        <InfoRow testID="phone-notifications-unavailable" title="Not on this phone yet" subtitle={unavailable} subtitleColor={tokens.textPrimary} wrap />
                    ) : (
                        <>
                            <InfoRow
                                testID="phone-notifications-needs-you"
                                title="When an agent needs you"
                                subtitle="Permissions, questions and errors. Quiet while you're at that Mac."
                                wrap
                                trailing={
                                    <Switch
                                        testID="phone-notifications-switch"
                                        label="When an agent needs you"
                                        on={on}
                                        busy={state.busy}
                                        onChange={(next) => {
                                            setTests(null);
                                            if (next) props.onEnable();
                                            else props.onDisable();
                                        }}
                                    />
                                }
                            />
                            <RowDivider />
                            <InfoRow
                                testID="phone-notifications-finished-row"
                                title="When an agent finishes"
                                subtitle={props.finished ? 'They alert, like a prompt does' : 'Off: they arrive quietly, in the notification list'}
                                wrap
                                trailing={<Switch testID="phone-notifications-finished" label="When an agent finishes" on={props.finished} disabled={!on} onChange={props.onFinished} />}
                            />
                        </>
                    )}
                </Card>
            </div>
            {state.error === null ? null : (
                <SettingsNote testID="phone-notifications-error" color={SETTINGS_DANGER} role="alert">
                    {state.error}
                </SettingsNote>
            )}
            {on ? (
                <>
                    <SettingsNote>Each host sends its own:</SettingsNote>
                    <div className="mx-3 mt-[8px]">
                        <Card variant="group" testID="phone-notifications-hosts">
                            {props.hosts.map((host, index) => {
                                const status = props.statuses.get(host.key);
                                const words = pushStatusWords(status);
                                const result = tests?.get(host.key);
                                return (
                                    <div key={host.key}>
                                        {index === 0 ? null : <RowDivider />}
                                        <InfoRow
                                            testID="phone-notifications-host"
                                            dataAttributes={{ 'data-host-key': host.key, 'data-push-state': status?.state ?? 'waiting' }}
                                            title={host.name}
                                            subtitle={result !== undefined ? (result.ok ? 'Test sent' : result.message) : words.text}
                                            subtitleColor={result !== undefined ? (result.ok ? tokens.statusRunning : SETTINGS_DANGER) : words.color}
                                        />
                                    </div>
                                );
                            })}
                        </Card>
                    </div>
                    <div className="px-3 pt-[10px]">
                        <SettingsButton testID="phone-notifications-test" className="w-full" disabled={!anyHostOn || testing} onClick={test}>
                            {testing ? 'Sending…' : 'Send a test notification'}
                        </SettingsButton>
                    </div>
                </>
            ) : null}
        </section>
    );
}
