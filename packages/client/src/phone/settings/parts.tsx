/**
 * Settings' own small parts, beside the kit's (`../kit`): a switch, a row that shows a value rather
 * than going anywhere, the buttons under a group, and the grey note under one. At the prototype's
 * sizes (`Settings.dc.html`): a 46 x 28 switch in a 44 pt target, rows of 52 pt and more, 46 pt
 * buttons with a 13 pt radius.
 */

import type { ReactElement, ReactNode } from 'react';

import { tokens } from '../../chrome/tokens';
import { phoneStyle } from '../style';

/** The danger red the phone's destructive actions use. */
export const SETTINGS_DANGER = '#E5484D';

export interface SwitchProps {
    readonly testID: string;
    /** What it turns on and off: the switch's accessible name. */
    readonly label: string;
    readonly on: boolean;
    readonly onChange: (on: boolean) => void;
    readonly disabled?: boolean;
    /** A change is on its way (asking permission, subscribing): drawn pending, not tappable. */
    readonly busy?: boolean;
    /** The track's colour when on: the green of "running" unless the switch arms something destructive (red). */
    readonly onColor?: string | undefined;
}

/** An on/off switch: the green of "running" when on (or `onColor`), a grey track when off. */
export function Switch(props: SwitchProps): ReactElement {
    const inert = props.disabled === true || props.busy === true;
    return (
        <button
            type="button"
            role="switch"
            data-testid={props.testID}
            aria-checked={props.on}
            aria-label={props.label}
            aria-busy={props.busy === true ? true : undefined}
            disabled={inert}
            data-on={props.on ? 'true' : 'false'}
            className="flex h-[44px] w-[54px] shrink-0 items-center justify-end"
            style={{ opacity: props.disabled === true ? 0.4 : props.busy === true ? 0.65 : 1 }}
            // Straight from the tap: turning notifications on asks for permission, and Safari only
            // shows that prompt inside the tap's own activation.
            onClick={() => props.onChange(!props.on)}
        >
            <span
                aria-hidden
                className="relative block h-[28px] w-[46px] rounded-full"
                style={{ background: props.on ? (props.onColor ?? tokens.statusRunning) : `color-mix(in srgb, ${tokens.textPrimary} 24%, ${tokens.windowBackground})`, transition: 'background 150ms ease-out' }}
            >
                <span
                    className="absolute top-[3px] block h-[22px] w-[22px] rounded-full"
                    style={{ left: props.on ? 21 : 3, background: '#FFFFFF', boxShadow: '0 1px 3px rgba(0, 0, 0, 0.3)', transition: 'left 150ms ease-out' }}
                />
            </span>
        </button>
    );
}

export interface InfoRowProps {
    readonly testID?: string;
    readonly title: ReactNode;
    readonly subtitle?: ReactNode;
    readonly subtitleColor?: string;
    /** Let the subtitle wrap (an explanation) rather than truncate (a status). */
    readonly wrap?: boolean;
    readonly trailing?: ReactNode;
    readonly dataAttributes?: Readonly<Record<string, string>>;
}

/** A row that states something, with a control or a value on the right; not itself a button. */
export function InfoRow(props: InfoRowProps): ReactElement {
    return (
        <div data-testid={props.testID} {...props.dataAttributes} className="flex min-h-[52px] items-center gap-3 px-[14px]">
            <span className="flex min-w-0 flex-1 flex-col gap-[2px] py-[9px]">
                <span className="truncate text-[15.5px] font-semibold leading-tight">{props.title}</span>
                {props.subtitle === undefined ? null : (
                    <span
                        className={`text-[12.5px] leading-[1.4] ${props.wrap === true ? '' : 'truncate'}`}
                        style={{ color: props.subtitleColor ?? tokens.textSecondary }}
                    >
                        {props.subtitle}
                    </span>
                )}
            </span>
            {props.trailing}
        </div>
    );
}

export interface SettingsButtonProps {
    readonly testID: string;
    readonly onClick: () => void;
    readonly children: ReactNode;
    /** `primary` the accent fill, `plain` a raised outline, `danger` red words on the outline. */
    readonly tone?: 'primary' | 'plain' | 'danger' | 'danger-fill';
    readonly disabled?: boolean;
    readonly ariaLabel?: string;
    /** `small` is the 34 pt Retry beside a row's text; the rest are 46 pt. */
    readonly size?: 'small' | 'regular';
    readonly className?: string;
}

/** A button under a group or in a row, at the prototype's size. */
export function SettingsButton(props: SettingsButtonProps): ReactElement {
    const tone = props.tone ?? 'plain';
    const small = props.size === 'small';
    const fill = tone === 'primary' ? phoneStyle.accentFill : tone === 'danger-fill' ? SETTINGS_DANGER : phoneStyle.raised;
    const border = tone === 'primary' ? phoneStyle.accentFill : tone === 'danger-fill' ? SETTINGS_DANGER : phoneStyle.raisedBorder;
    const color = tone === 'primary' ? phoneStyle.onAccent : tone === 'danger-fill' ? '#FFFFFF' : tone === 'danger' ? SETTINGS_DANGER : tokens.textPrimary;
    return (
        <button
            type="button"
            data-testid={props.testID}
            aria-label={props.ariaLabel}
            disabled={props.disabled ?? false}
            className={`flex shrink-0 items-center justify-center gap-2 border font-semibold whitespace-nowrap ${small ? 'h-[34px] rounded-[11px] px-3 text-[13px]' : 'h-[46px] rounded-[13px] px-2 text-[14.5px]'} ${props.className ?? ''}`}
            style={{ background: fill, borderColor: border, color, opacity: props.disabled === true ? 0.45 : 1 }}
            onClick={props.onClick}
        >
            {props.children}
        </button>
    );
}

/**
 * A host's dot, as the prototype draws it: filled green when it answers, a hollow ring when it
 * does not (never amber, which is the colour of something that needs the person).
 */
export function HostStateDot(props: { readonly connected: boolean; readonly size?: number }): ReactElement {
    const size = props.size ?? 8;
    return (
        <span
            aria-hidden
            data-connected={props.connected ? 'true' : 'false'}
            className="block shrink-0 rounded-full"
            style={
                props.connected
                    ? { width: size, height: size, background: tokens.statusRunning }
                    : { width: size, height: size, border: `1.5px solid ${tokens.textTertiary}` }
            }
        />
    );
}

/** The grey line of explanation under a group. */
export function SettingsNote(props: { readonly testID?: string; readonly children: ReactNode; readonly color?: string; readonly role?: 'alert' }): ReactElement {
    return (
        <p data-testid={props.testID} role={props.role} className="m-0 px-5 pt-[10px] text-[12.5px] leading-[1.45]" style={{ color: props.color ?? tokens.textTertiary }}>
            {props.children}
        </p>
    );
}
