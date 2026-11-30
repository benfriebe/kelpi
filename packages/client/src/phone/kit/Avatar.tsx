/**
 * A workspace's avatar: its colour as the fill, its icon or first letter on it, the same mark the
 * desktop's sidebar row wears. Rounded square in a list, round on the session's switcher pill
 * (the prototype draws both).
 */

import type { ReactElement } from 'react';

import type { WorkspaceState } from '@kelpi/daemon/store';

import { avatarLetter, iconGlyph } from '../../chrome/icons';
import { workspaceColorHex, type ChromeBucket } from '../../chrome/theme';
import { textOn } from '../style';

export interface AvatarProps {
    readonly workspace: Pick<WorkspaceState, 'name' | 'color' | 'icon'>;
    readonly bucket: ChromeBucket;
    readonly size?: number;
    readonly shape?: 'rounded' | 'circle';
}

export function Avatar(props: AvatarProps): ReactElement {
    const size = props.size ?? 28;
    const glyph = iconGlyph(props.workspace.icon);
    const fill = workspaceColorHex(props.workspace.color, props.bucket);
    return (
        <span
            aria-hidden
            data-avatar-shape={props.shape ?? 'rounded'}
            className="flex shrink-0 items-center justify-center font-bold"
            style={{
                width: size,
                height: size,
                borderRadius: props.shape === 'circle' ? size / 2 : Math.round(size * 0.29),
                background: fill,
                // The letter reads on its own swatch: dark on yellow or white, white on blue.
                color: textOn(fill),
                fontSize: Math.round(size * 0.42)
            }}
        >
            {glyph ?? avatarLetter(props.workspace.name)}
        </span>
    );
}
