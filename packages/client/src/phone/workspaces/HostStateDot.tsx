/**
 * A host's dot, as both roots draw it (prototype `Main`'s chips, `HomeMore`'s section headers):
 * filled green while it answers, amber while the phone dials it for the first time, and a hollow
 * ring once it is out of reach, including while Kelpi keeps retrying a host that dropped: "offline
 * since 14:02" is an outage, not a dial.
 */

import type { ReactElement } from 'react';

import { tokens } from '../../chrome/tokens';
import type { ConnectionStatus } from '../../connection';
import { hostDotColor } from '../parts';

export function HostStateDot(props: { readonly status: ConnectionStatus; readonly offline?: boolean; readonly size?: number }): ReactElement {
    const size = props.size ?? 8;
    const down = props.offline === true || (props.status !== 'connected' && props.status !== 'connecting' && props.status !== 'reconnecting');
    return (
        <span
            aria-hidden
            data-status={props.status}
            data-offline={down ? 'true' : 'false'}
            className="shrink-0 rounded-full"
            style={{ width: size, height: size, ...(down ? { border: `1.5px solid ${tokens.textTertiary}`, boxSizing: 'border-box' } : { background: hostDotColor(props.status) }) }}
        />
    );
}
