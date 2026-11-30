/**
 * The phone session lab: the composer and the Text view on a real pane, in a frame shaped like
 * the session screen they will be mounted in (DESIGN.md 3.4), so the owner and task B2 can see and
 * use them before the shell rebuild wires them in. DEV ONLY (`./index.html` says why it never
 * ships).
 *
 * The address chooses what to show:
 *
 *   ?form=phone&phone-lab=composer&pane=<id>   the Text view with the composer under it
 *   ?form=phone&phone-lab=text&pane=<id>       the Text view alone
 *   ?form=phone&phone-lab=composer             a list of the host's terminal panes to pick from
 *   &focus=1                                   focus the composer (its accessory row shows)
 *   &fault=refuse | &fault=timeout             make the composer's sends fail, to see the failure
 *
 * The frame is the lab's, not the shell's: a plain header with the pane's name and status stands
 * in for A1's session header, and there is no toolbar.
 */

import { useMemo, type ReactElement } from 'react';
import { useStore } from 'zustand';

import { tokens } from '../../../chrome/tokens';
import { CommandTimeoutError, type CommandClient, type CommandReply } from '../../../connection';
import { selectPane, type KelpiRuntime } from '../../../state';
import { ORIGIN_HOST_KEY } from '../../model';
import { phoneStyle, phoneThemeVars } from '../../style';
import { PhoneComposer } from '../PhoneComposer';
import { PhoneTextView } from '../PhoneTextView';
import { agentName, composerAgent } from '../composer-send';

export type LabMode = 'composer' | 'text';
export type LabFault = 'refuse' | 'timeout' | null;

export interface LabOptions {
    readonly mode: LabMode;
    readonly paneID: string | null;
    readonly focus: boolean;
    readonly fault: LabFault;
}

export function labOptions(search: string): LabOptions {
    const params = new URLSearchParams(search);
    const fault = params.get('fault');
    return {
        mode: params.get('phone-lab') === 'text' ? 'text' : 'composer',
        paneID: params.get('pane'),
        focus: params.get('focus') === '1',
        fault: fault === 'refuse' || fault === 'timeout' ? fault : null
    };
}

/**
 * The runtime with its `pane-send` made to fail, for screenshots of the failure state. Only the
 * lab does this; the composer itself is given an ordinary runtime.
 */
function withFault(runtime: KelpiRuntime, fault: LabFault): KelpiRuntime {
    if (fault === null) return runtime;
    const failing = (): Promise<CommandReply> =>
        fault === 'refuse'
            ? Promise.resolve({ ok: false, error: 'the lab refused this send (fault=refuse)' })
            : new Promise((_, reject) => setTimeout(() => reject(new CommandTimeoutError('pane-send', 1500)), 1500));
    const commands = new Proxy(runtime.commands, {
        get(target, property) {
            if (property === 'sendText') return failing;
            const value = Reflect.get(target, property, target) as unknown;
            return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        }
    }) as CommandClient;
    return { ...runtime, commands };
}

function bucket(): 'light' | 'dark' {
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function PhoneSessionLab(props: { readonly runtime: KelpiRuntime; readonly options: LabOptions }): ReactElement {
    const { options } = props;
    const runtime = useMemo(() => withFault(props.runtime, options.fault), [props.runtime, options.fault]);
    const connection = useStore(runtime.store, (state) => state.ui.connection);
    return (
        <div
            data-testid="phone-session-lab"
            className="fixed inset-0 flex flex-col"
            style={{ ...phoneThemeVars(bucket()), background: tokens.windowBackground, color: tokens.textPrimary, fontFamily: 'var(--kelpi-font-ui, system-ui)' }}
        >
            {options.paneID === null ? (
                <PanePicker runtime={runtime} options={options} connected={connection === 'connected'} />
            ) : (
                <Session runtime={runtime} paneID={options.paneID} options={options} />
            )}
        </div>
    );
}

function Session(props: { readonly runtime: KelpiRuntime; readonly paneID: string; readonly options: LabOptions }): ReactElement {
    const pane = useStore(props.runtime.store, (state) => selectPane(state, props.paneID));
    const agent = composerAgent(pane?.agentKind ?? null);
    const status = pane?.status ?? 'idle';
    const statusText = status === 'running' ? 'working' : status === 'waitingForInput' ? 'finished · your turn' : 'idle';
    const statusColor = status === 'running' ? tokens.statusRunning : status === 'waitingForInput' ? tokens.statusWaiting : tokens.textSecondary;
    return (
        <>
            <header className="flex h-[48px] shrink-0 items-center gap-[10px] px-[14px]" style={{ borderBottom: `1px solid ${tokens.divider}` }}>
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold">{pane?.label ?? (agent === null ? 'Terminal' : agentName(agent))}</span>
                    <span className="flex items-center gap-[6px] text-[12.5px] font-semibold" style={{ color: statusColor }}>
                        <span className="inline-block h-[7px] w-[7px] rounded-full" style={{ background: statusColor }} />
                        {pane === null ? 'pane not found' : `${agent === null ? 'shell' : agentName(agent)} · ${statusText}`}
                    </span>
                </span>
                <span className="rounded-full px-2 py-[2px] text-[11px] font-bold uppercase tracking-wide" style={{ background: phoneStyle.well, color: tokens.textSecondary }}>
                    Lab · {props.options.mode}
                </span>
            </header>
            <div className="min-h-0 flex-1">
                <PhoneTextView runtime={props.runtime} paneID={props.paneID} visible />
            </div>
            {props.options.mode === 'composer' ? (
                <PhoneComposer runtime={props.runtime} hostKey={ORIGIN_HOST_KEY} paneID={props.paneID} autoFocus={props.options.focus} />
            ) : null}
        </>
    );
}

function PanePicker(props: { readonly runtime: KelpiRuntime; readonly options: LabOptions; readonly connected: boolean }): ReactElement {
    const workspaces = useStore(props.runtime.store, (state) => state.daemon.state.workspaces);
    const link = (paneID: string): string => {
        const params = new URLSearchParams(location.search);
        params.set('pane', paneID);
        return `${location.pathname}?${params.toString()}`;
    };
    return (
        <div className="min-h-0 flex-1 overflow-y-auto px-[14px] py-4">
            <h1 className="text-[22px] font-bold">Phone lab</h1>
            <p className="mt-1 text-[13px]" style={{ color: tokens.textSecondary }}>
                {props.connected ? `Pick a terminal pane for the ${props.options.mode === 'text' ? 'Text view' : 'composer'}.` : 'Connecting to the daemon…'}
            </p>
            <ul className="mt-3 flex flex-col gap-2">
                {workspaces.flatMap((workspace) =>
                    workspace.panes
                        .filter((pane) => pane.type === 'shell')
                        .map((pane) => (
                            <li key={pane.id}>
                                <a
                                    href={link(pane.id)}
                                    data-testid={`phone-lab-pane-${pane.id}`}
                                    className="flex min-h-[54px] flex-col justify-center rounded-[14px] px-[14px] no-underline"
                                    style={{ background: phoneStyle.card, border: `1px solid ${phoneStyle.cardBorder}`, color: tokens.textPrimary }}
                                >
                                    <span className="text-[15px] font-semibold">
                                        {workspace.name}
                                        {pane.label === null ? '' : ` · ${pane.label}`}
                                    </span>
                                    <span className="text-[12.5px]" style={{ color: tokens.textSecondary }}>
                                        {pane.agentKind ?? 'shell'} · {pane.status}
                                    </span>
                                </a>
                            </li>
                        ))
                )}
            </ul>
        </div>
    );
}
