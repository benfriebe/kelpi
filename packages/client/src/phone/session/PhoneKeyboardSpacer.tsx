/**
 * The bottom of the session while a field in its chrome has the software keyboard (the composer,
 * or the Text view's Find): the toolbar and the key bar have stepped aside, and this takes the
 * keyboard's height under the dock, so the field rides the keyboard's top edge.
 *
 * Two ways a keyboard reaches the page (`keyboard.ts`):
 *
 *   - as an INSET (iOS, and Chrome's default `resizes-visual`): the window keeps its height and
 *     the keyboard covers its bottom. The inset is read from the visual viewport on every frame of
 *     the animation (`useSoftKeyboardInset`), so the field rises with the keyboard. iOS ignores
 *     `interactive-widget`, which is why this is `visualViewport` everywhere (DESIGN.md 3.4);
 *   - as a SHORTER WINDOW (`resizes-content`, Chrome on Android): the inset reads zero, the layout
 *     already ends at the keyboard, and this is only the home indicator's inset.
 *
 * A component of its own, mounted only while such a field has focus, so a keyboard animating for
 * the TERMINAL (which `PhoneKeyBar` rides) re-renders nothing here, and the visual viewport's
 * frequent `scroll` events re-render this strip rather than the whole shell.
 */

import type { ReactElement } from 'react';

import { defaultFormFactorWindow, useSoftKeyboardInset, type FormFactorWindow } from '../../chrome/form-factor';
import { phoneStyle } from '../style';
import { PHONE_BOTTOM_GUTTER } from '../ui';

export function PhoneKeyboardSpacer(props: { readonly formFactorWindow?: FormFactorWindow | undefined }): ReactElement {
    const inset = useSoftKeyboardInset(props.formFactorWindow ?? defaultFormFactorWindow());
    return (
        <div
            aria-hidden
            data-testid="phone-keyboard-spacer"
            data-inset={inset}
            className="shrink-0"
            // Over a keyboard the home indicator's inset is under the keyboard too.
            style={{ height: inset > 0 ? inset : PHONE_BOTTOM_GUTTER, background: phoneStyle.sunken }}
        />
    );
}
