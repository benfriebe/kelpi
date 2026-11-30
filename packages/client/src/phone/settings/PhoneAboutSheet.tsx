/**
 * About: which Kelpi this phone runs, and each host's.
 *
 * The app on a phone is the bundle its origin serves (ARCHITECTURE.md: the daemon serves the
 * client), so "Kelpi on this phone" is the origin's version, and it updates when that Mac's Kelpi
 * does. Every other host reports its own (`daemon.info.version`, from its welcome); one the phone
 * has not reached yet says so.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import { Card, RowDivider, Sheet } from '../kit';
import type { PhoneHostReading } from '../fleet';
import { ORIGIN_HOST_KEY } from '../model';
import { hostKindWords } from './host-status';
import { InfoRow, SettingsNote } from './parts';

export interface PhoneAboutSheetProps {
    readonly open: boolean;
    readonly fleet: readonly PhoneHostReading[];
    readonly versions: ReadonlyMap<string, string>;
    readonly originName: string;
    readonly onClose: () => void;
}

function Value(props: { readonly children: string; readonly muted?: boolean }): ReactElement {
    return (
        <span className="max-w-[45%] shrink-0 truncate text-right text-[14px]" style={{ color: props.muted === true ? tokens.textTertiary : tokens.textSecondary }}>
            {props.children}
        </span>
    );
}

export function PhoneAboutSheet(props: PhoneAboutSheetProps): ReactElement | null {
    const app = props.versions.get(ORIGIN_HOST_KEY) ?? null;
    return (
        <Sheet
            open={props.open}
            label="About Kelpi"
            testID="phone-about"
            detent="fit"
            onClose={props.onClose}
            header={<span className="text-[18px] font-bold tracking-[-0.01em]">About Kelpi</span>}
        >
            <div className="flex flex-col pb-4">
                <div className="mx-3">
                    <Card variant="group">
                        <InfoRow
                            testID="phone-about-app"
                            title="Kelpi on this phone"
                            subtitle={`Served by ${props.originName}`}
                            trailing={<Value muted={app === null}>{app ?? 'Not known yet'}</Value>}
                        />
                        {props.fleet.map((reading) => {
                            const version = props.versions.get(reading.host.key) ?? null;
                            return (
                                <div key={reading.host.key}>
                                    <RowDivider />
                                    <InfoRow
                                        testID="phone-about-host"
                                        dataAttributes={{ 'data-host-key': reading.host.key }}
                                        title={reading.host.name}
                                        subtitle={hostKindWords(reading.host.kind, props.originName)}
                                        trailing={
                                            <Value muted={version === null || reading.otherVersion}>
                                                {reading.otherVersion ? 'Different version' : (version ?? 'Not reached yet')}
                                            </Value>
                                        }
                                    />
                                </div>
                            );
                        })}
                    </Card>
                </div>
                <SettingsNote>The app on this phone comes from {props.originName}, so it updates when that Mac's Kelpi does. Every host needs the same version.</SettingsNote>
            </div>
        </Sheet>
    );
}
