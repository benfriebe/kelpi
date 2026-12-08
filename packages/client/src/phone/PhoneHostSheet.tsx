/**
 * "Add a Mac": a pasted (or scanned) pairing URL and an optional name (`phone/hosts.ts` explains
 * why the list is the phone's own). The URL field is the whole gesture; Paste reads the clipboard
 * inside the tap so the person does not have to long-press into the field, and Scan reads the code
 * the Mac draws (`PhoneQrScanSheet.tsx`) into the same field. Settings' "Scan a Mac's code" opens
 * this sheet straight onto the camera, and "Paste a link" onto the field.
 *
 * Drawn with the kit (`kit/Sheet.tsx`) at Settings' sizes, so it reads as part of the same screen.
 *
 * The same form pairs the app's OWN Mac when that Mac refused it (`purpose: 'origin'`, #507, from
 * `PhoneOriginPairing.tsx`): the link alone, no name (the origin is never in the host list), and a
 * scanned code goes straight through rather than waiting for a second tap.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';

import { tokens } from '../chrome/tokens';
import { PhoneGlyph } from './glyphs';
import { parsePairingURL, suggestedHostName } from './hosts';
import { Sheet } from './kit';
import { PhoneQrScanSheet } from './PhoneQrScanSheet';
import type { QrCamera } from './qr-camera';
import { phoneStyle } from './style';

/** `add`: Settings' Add a Mac. `origin`: pair this app's own Mac again, from the refusal screen. */
export type PhoneHostSheetPurpose = 'add' | 'origin';

export interface PhoneHostSheetProps {
    readonly open: boolean;
    readonly purpose?: PhoneHostSheetPurpose | undefined;
    readonly existingNames: readonly string[];
    /** Returns words to show instead of closing when the link will not do. */
    readonly onAdd: (name: string, url: string) => string | void;
    readonly onClose: () => void;
    /** Injected for tests; the app reads `navigator.clipboard`. */
    readonly readClipboard?: (() => Promise<string>) | undefined;
    /** Open straight onto the camera (Settings' Scan a Mac's code), not the URL field. */
    readonly scanOnOpen?: boolean | undefined;
    /** Injected for tests; the app uses the device camera. */
    readonly camera?: QrCamera | undefined;
}

async function defaultReadClipboard(): Promise<string> {
    const clipboard = (globalThis as { navigator?: { clipboard?: { readText?: () => Promise<string> } } }).navigator?.clipboard;
    if (clipboard?.readText === undefined) throw new Error('clipboard unavailable');
    return clipboard.readText();
}

const DANGER = '#E5484D';
const FIELD_CLASS = 'h-[48px] min-w-0 w-full rounded-[13px] border px-[14px] text-[16px] outline-none';
const SIDE_BUTTON_CLASS = 'flex h-[48px] shrink-0 items-center justify-center gap-[6px] rounded-[13px] border px-[14px] text-[14.5px] font-semibold';

export function PhoneHostSheet(props: PhoneHostSheetProps): ReactElement | null {
    const [name, setName] = useState('');
    const [url, setUrl] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [scanning, setScanning] = useState(false);
    const urlRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        if (!props.open) return;
        setName('');
        setUrl('');
        setError(null);
        const scan = props.scanOnOpen === true;
        setScanning(scan);
        // Not under the camera: a focused field would raise the keyboard over the viewfinder.
        if (scan) return;
        const frame = requestAnimationFrame(() => urlRef.current?.focus());
        return () => cancelAnimationFrame(frame);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `scanOnOpen` is read as the sheet opens, not watched
    }, [props.open]);

    const fieldStyle = { background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary } as const;
    const sideStyle = { background: phoneStyle.card, borderColor: phoneStyle.raisedBorder, color: tokens.textPrimary } as const;

    const origin = props.purpose === 'origin';

    const submitURL = (text: string): void => {
        const parsed = parsePairingURL(text);
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        const label = origin ? '' : name.trim().length > 0 ? name.trim() : suggestedHostName(parsed.hostname, props.existingNames);
        const refusal = props.onAdd(label, parsed.url);
        if (typeof refusal === 'string') {
            setError(refusal);
            return;
        }
        props.onClose();
    };

    const submit = (event: FormEvent): void => {
        event.preventDefault();
        submitURL(url);
    };

    const title = origin ? 'Pair this phone' : 'Add a Mac';

    const paste = (): void => {
        const read = props.readClipboard ?? defaultReadClipboard;
        read().then(
            (text) => {
                setUrl(text.trim());
                setError(null);
            },
            () => {
                setError('the clipboard could not be read - long-press the field to paste');
            }
        );
    };

    return (
        <Sheet
            open={props.open}
            label={title}
            testID={origin ? 'phone-pair-sheet' : 'phone-host-sheet'}
            detent="fit"
            onClose={props.onClose}
            header={<span className="text-[18px] font-bold tracking-[-0.01em]">{title}</span>}
        >
            <form className="flex flex-col gap-[14px] px-4 pt-1 pb-4" onSubmit={submit} data-testid="phone-host-form">
                <label className="flex flex-col gap-[6px]">
                    <span className="text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textSecondary }}>
                        Pairing link
                    </span>
                    <input
                        ref={urlRef}
                        data-testid="phone-host-url"
                        className={FIELD_CLASS}
                        style={fieldStyle}
                        value={url}
                        placeholder="https://mac.tailnet.ts.net/?token=kd_…"
                        inputMode="url"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        onChange={(event) => {
                            setUrl(event.target.value);
                            setError(null);
                        }}
                    />
                </label>
                <div className="grid grid-cols-2 gap-2">
                    <button type="button" data-testid="phone-host-paste" className={SIDE_BUTTON_CLASS} style={sideStyle} onClick={paste}>
                        <PhoneGlyph name="clipboard" size={18} />
                        Paste
                    </button>
                    <button type="button" data-testid="phone-host-scan" aria-label="Scan pairing code" className={SIDE_BUTTON_CLASS} style={sideStyle} onClick={() => setScanning(true)}>
                        <PhoneGlyph name="qr" size={18} weight={2} />
                        Scan
                    </button>
                </div>
                {origin ? null : (
                    <label className="flex flex-col gap-[6px]">
                        <span className="text-[12.5px] font-bold tracking-[0.06em] uppercase" style={{ color: tokens.textSecondary }}>
                            Name (optional)
                        </span>
                        <input
                            data-testid="phone-host-name"
                            className={FIELD_CLASS}
                            style={fieldStyle}
                            value={name}
                            placeholder="the machine's name"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </label>
                )}
                <span className="text-[12.5px] leading-[1.45]" style={{ color: tokens.textTertiary }}>
                    {origin
                        ? 'On the Mac: run kelpid pair --tailnet --qr, or Settings ▸ Remote ▸ Pair a device, then scan its code or paste its link here. The token stays on this phone.'
                        : 'On that Mac: Settings ▸ Remote ▸ Pair a device, then scan its code or copy the link here. The token stays on this phone.'}
                </span>
                {error === null ? null : (
                    <span data-testid="phone-host-error" role="alert" className="text-[13px]" style={{ color: DANGER }}>
                        {error}
                    </span>
                )}
                <button
                    type="submit"
                    data-testid="phone-host-add"
                    className="flex h-[48px] items-center justify-center rounded-[14px] text-[15px] font-semibold"
                    style={{ background: phoneStyle.accentFill, color: phoneStyle.onAccent }}
                >
                    {origin ? 'Pair and connect' : 'Add this Mac'}
                </button>
            </form>
            <PhoneQrScanSheet
                open={props.open && scanning}
                camera={props.camera}
                onScan={(scanned) => {
                    setUrl(scanned);
                    setError(null);
                    setScanning(false);
                    // Nothing else to fill in: the code is the whole answer.
                    if (origin) submitURL(scanned);
                }}
                onClose={() => setScanning(false)}
            />
        </Sheet>
    );
}
