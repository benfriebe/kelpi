/**
 * "Terminal on this phone" (DESIGN.md §3.8, prototype `Settings.dc.html`): the phone's own terminal
 * text size and when its key bar shows. Both are kept on the phone (`localStorage`) and never in
 * daemon state, because both are about this screen, not the Mac's.
 *
 *   Text size  B3's phone-local size (`terminal/phone-font-size.ts`, which a pinch on a terminal
 *              also writes): − and + step it inside 9 to 20, and "Use the Mac's size" drops it so
 *              the panes follow the daemon again.
 *   Key bar    Auto, Always or Never (`terminal/phone-key-bar-mode.ts`). The shell honours it
 *              (`PhoneShell.tsx`, `PhoneKeyBar`'s `show`): Auto in raw mode only (the composer's
 *              ⌨), Always in compose mode too with the keyboard down, Never never.
 *   Key bar keys  the customisable bar (2026-12-05): opens Settings' `settings-key-bar` sheet
 *              (`PhoneKeyBarEditor.tsx`), where each kind of pane's middle is arranged. The row
 *              says which sets are the person's own (`terminal/key-bar-layout.ts`).
 *
 * B5 kept this section's place between Notifications and More; the integration filled it.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import {
    KEY_BAR_SET_LABEL,
    PHONE_KEY_BAR_MODES,
    PHONE_TERMINAL_FONT_SIZE_MAX,
    PHONE_TERMINAL_FONT_SIZE_MIN,
    useKeyBarMiddle,
    usePhoneKeyBarMode,
    usePhoneTerminalFontSize,
    writePhoneKeyBarMode,
    writePhoneTerminalFontSize,
    type KeyBarSet,
    type PhoneKeyBarMode
} from '../../terminal';
import { PhoneGlyph } from '../glyphs';
import { Card, Row, RowDivider, SectionLabel } from '../kit';
import { phoneStyle } from '../style';
import { InfoRow, SettingsButton, SettingsNote } from './parts';

export interface PhoneTerminalSectionProps {
    /** The size the panes draw at when the phone has none of its own: the Mac's (its ghostty `font-size`). */
    readonly macFontSize: number;
    /** The origin's name, for "Same as Studio". */
    readonly originName: string;
    /** Open Key bar keys, the editor for each set's middle (Settings' `settings-key-bar` sheet). */
    readonly onEditKeyBar?: (() => void) | undefined;
}

/** "Your keys for Shell", "Your keys for Claude Code and Shell", or the defaults' line. */
export function keyBarKeysSubtitle(own: readonly KeyBarSet[]): string {
    if (own.length === 0) return 'Tab, ⇧ and the rest, for each kind of pane';
    const names = own.map((set) => KEY_BAR_SET_LABEL[set]);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${String(names.at(-1))}`;
    return `Your keys for ${String(list)}`;
}

const MODE_LABEL: Readonly<Record<PhoneKeyBarMode, string>> = { auto: 'Auto', always: 'Always', never: 'Never' };

// Device round 1: the message field is where you type; ⌨ beside it types straight into the
// terminal (raw mode), and these say when the key bar comes with it.
const MODE_NOTE: Readonly<Record<PhoneKeyBarMode, string>> = {
    auto: 'Shows when you type straight into the terminal with ⌨ beside the message field. Done puts it away.',
    always: 'Also shows above the message field while the keyboard is down, so arrows and Enter are one tap away.',
    never: 'Never shows. ⌨ still types straight into the terminal, with the keyboard alone.'
};

function StepButton(props: { readonly testID: string; readonly label: string; readonly disabled: boolean; readonly onPress: () => void; readonly children: string }): ReactElement {
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.label}
            disabled={props.disabled}
            className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-[12px] border text-[20px] font-semibold"
            style={{ background: phoneStyle.raised, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary, opacity: props.disabled ? 0.4 : 1 }}
            onClick={props.onPress}
        >
            {props.children}
        </button>
    );
}

export function PhoneTerminalSection(props: PhoneTerminalSectionProps): ReactElement {
    const own = usePhoneTerminalFontSize(true);
    const size = own ?? props.macFontSize;
    const mode = usePhoneKeyBarMode();
    const step = (by: number): void => writePhoneTerminalFontSize(size + by);
    // Which sets the person has made their own: three reads of one store, in a fixed order.
    const claude = useKeyBarMiddle('claude');
    const codex = useKeyBarMiddle('codex');
    const shell = useKeyBarMiddle('shell');
    const ownSets: readonly KeyBarSet[] = [
        ...(claude.isDefault ? [] : (['claude'] as const)),
        ...(codex.isDefault ? [] : (['codex'] as const)),
        ...(shell.isDefault ? [] : (['shell'] as const))
    ];
    return (
        <section data-testid="phone-terminal-settings" aria-label="Terminal on this phone">
            <SectionLabel as="h2">Terminal on this phone</SectionLabel>
            <div className="mx-3">
                <Card variant="group">
                    <InfoRow
                        testID="phone-terminal-text-size"
                        dataAttributes={{ 'data-size': String(size), 'data-own': own === null ? 'false' : 'true' }}
                        title="Text size"
                        subtitle={own === null ? `Same as ${props.originName} · pinch a terminal to change it` : 'This phone only · pinch a terminal to change it'}
                        trailing={
                            <span className="flex shrink-0 items-center gap-[6px]">
                                <StepButton testID="phone-terminal-text-smaller" label="Smaller text" disabled={size <= PHONE_TERMINAL_FONT_SIZE_MIN} onPress={() => step(-1)}>
                                    −
                                </StepButton>
                                <span data-testid="phone-terminal-text-size-value" className="min-w-[46px] text-center text-[15px] tabular-nums" style={{ color: tokens.textSecondary }}>
                                    {`${String(size)} pt`}
                                </span>
                                <StepButton testID="phone-terminal-text-larger" label="Larger text" disabled={size >= PHONE_TERMINAL_FONT_SIZE_MAX} onPress={() => step(1)}>
                                    +
                                </StepButton>
                            </span>
                        }
                    />
                    {own === null ? null : (
                        <>
                            <RowDivider />
                            <InfoRow
                                testID="phone-terminal-text-size-reset-row"
                                title={`Use ${props.originName}’s size`}
                                subtitle={`${String(props.macFontSize)} pt, as on the Mac`}
                                trailing={
                                    <SettingsButton testID="phone-terminal-text-size-reset" size="small" onClick={() => writePhoneTerminalFontSize(null)}>
                                        Reset
                                    </SettingsButton>
                                }
                            />
                        </>
                    )}
                    <RowDivider />
                    <InfoRow
                        testID="phone-terminal-key-bar"
                        dataAttributes={{ 'data-mode': mode }}
                        title="Key bar"
                        trailing={
                            <span role="radiogroup" aria-label="Key bar" className="flex shrink-0 rounded-[11px] p-[2px]" style={{ background: phoneStyle.well, border: `1px solid ${phoneStyle.raisedBorder}` }}>
                                {PHONE_KEY_BAR_MODES.map((choice) => (
                                    <button
                                        key={choice}
                                        type="button"
                                        role="radio"
                                        aria-checked={mode === choice}
                                        data-testid={`phone-terminal-key-bar-${choice}`}
                                        className="flex h-[44px] min-w-[60px] items-center justify-center rounded-[9px] px-2 text-[14px] font-semibold"
                                        style={{
                                            background: mode === choice ? phoneStyle.raised : 'transparent',
                                            color: mode === choice ? tokens.textPrimary : tokens.textSecondary
                                        }}
                                        onClick={() => writePhoneKeyBarMode(choice)}
                                    >
                                        {MODE_LABEL[choice]}
                                    </button>
                                ))}
                            </span>
                        }
                    />
                    {props.onEditKeyBar === undefined ? null : (
                        <>
                            <RowDivider />
                            <Row
                                testID="phone-terminal-key-bar-keys"
                                dataAttributes={{ 'data-own-sets': ownSets.join(' ') }}
                                onClick={props.onEditKeyBar}
                                title="Key bar keys"
                                subtitle={keyBarKeysSubtitle(ownSets)}
                                trailing={
                                    <span className="flex shrink-0" style={{ color: tokens.textTertiary }}>
                                        <PhoneGlyph name="chevron-right" size={16} weight={2.4} />
                                    </span>
                                }
                            />
                        </>
                    )}
                </Card>
            </div>
            <SettingsNote testID="phone-terminal-key-bar-note">{MODE_NOTE[mode]}</SettingsNote>
        </section>
    );
}
