/**
 * "Pair this phone": the way forward when the app's own Mac refuses its token (#507).
 *
 * The connection splash is all a phone has before its first snapshot, and a token refusal used to
 * leave it there with "Try again", which cannot help, and a hint to open `kelpid url`, which a
 * Home Screen app cannot do: the app cannot be handed a `?token=` link (iOS opens those in Safari,
 * whose storage is not the app's), and its `start_url` is a bare `/` on purpose. So the splash
 * offers what Settings offers for a second Mac: scan the code `kelpid pair --qr` draws, or paste
 * the link. The token is read off the link here, written to this app's storage
 * (`app/config.ts` `rememberToken`) and the page reloads, which resolves the target afresh exactly
 * as a launch does. It never goes into the address bar on the way.
 *
 * The handoff cookie (`app/config.ts`) means a fresh install usually never sees this; this is for
 * the rest: an iPhone before iOS 17.2, a phone that was revoked and paired again, an app added
 * before Safari ever had the token.
 */

import { useState, type ReactElement } from 'react';

import { rememberToken, type StorageLike } from '../app/config';
import { PhoneGlyph } from './glyphs';
import { parseOriginPairing } from './hosts';
import { PhoneHostSheet } from './PhoneHostSheet';
import type { QrCamera } from './qr-camera';
import { phoneStyle } from './style';

export interface PhoneOriginPairingProps {
    /** The Mac this app talks to: `location.origin`, or the `?daemon=` override's. */
    readonly origin: string;
    /** Test seams: the camera, the clipboard, where the token is kept, and what happens next. */
    readonly camera?: QrCamera | undefined;
    readonly readClipboard?: (() => Promise<string>) | undefined;
    readonly storage?: StorageLike | null | undefined;
    /** After the token is kept. The app reloads, so everything starts from the new token. */
    readonly onPaired?: (() => void) | undefined;
}

const BUTTON_CLASS = 'flex h-[44px] min-w-0 items-center justify-center gap-[6px] rounded-[12px] border px-3 text-[14px] font-semibold';

/**
 * The origin a pairing link has to match: the `?daemon=` override's when the page was pointed at
 * another daemon (its token is that daemon's), else the page's own.
 */
export function pairingOrigin(daemonURL: string | undefined, location: { readonly origin: string } | undefined = (globalThis as { location?: { origin: string } }).location): string {
    if (daemonURL !== undefined) {
        try {
            return new URL(daemonURL).origin;
        } catch {
            // Not a URL: `resolveWsUrl` would not have reached it either; fall back to the page.
        }
    }
    return location?.origin ?? '';
}

function reloadPage(): void {
    (globalThis as { location?: { reload(): void } }).location?.reload();
}

export function PhoneOriginPairing(props: PhoneOriginPairingProps): ReactElement {
    const [sheet, setSheet] = useState<'scan' | 'paste' | null>(null);
    const buttonStyle = { background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: 'inherit' } as const;
    return (
        <div data-testid="phone-origin-pairing" className="mt-1 flex w-full flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
                <button type="button" data-testid="phone-origin-pair-scan" className={BUTTON_CLASS} style={buttonStyle} onClick={() => setSheet('scan')}>
                    <PhoneGlyph name="qr" size={17} weight={2} />
                    Scan code
                </button>
                <button type="button" data-testid="phone-origin-pair-paste" className={BUTTON_CLASS} style={buttonStyle} onClick={() => setSheet('paste')}>
                    <PhoneGlyph name="clipboard" size={17} />
                    Paste link
                </button>
            </div>
            <PhoneHostSheet
                purpose="origin"
                open={sheet !== null}
                scanOnOpen={sheet === 'scan'}
                camera={props.camera}
                readClipboard={props.readClipboard}
                existingNames={[]}
                onAdd={(_name, url) => {
                    const parsed = parseOriginPairing(url, props.origin);
                    if (!parsed.ok) return parsed.error;
                    rememberToken(parsed.token, props.storage);
                    (props.onPaired ?? reloadPage)();
                    return undefined;
                }}
                onClose={() => setSheet(null)}
            />
        </div>
    );
}
