/**
 * "Pair this phone" on the refusal splash (#507): the link's token reaches this app's storage,
 * never the address bar, and only a link for this app's own Mac is taken.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TOKEN_STORAGE_KEY, type StorageLike } from '../app/config';
import { pairingOrigin, PhoneOriginPairing } from './PhoneOriginPairing';
import type { QrCamera } from './qr-camera';

afterEach(cleanup);

const ORIGIN = 'https://studio.tail1234.ts.net';
const LINK = `${ORIGIN}/?token=kd_fresh`;

function memoryStorage(): StorageLike & { readonly data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
        data,
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => {
            data.set(key, value);
        },
        removeItem: (key) => {
            data.delete(key);
        }
    };
}

function fakeCamera(): { camera: QrCamera; show(text: string): void; live(): boolean } {
    let onText: ((text: string) => void) | null = null;
    return {
        camera: {
            start(_video, report) {
                onText = report;
                return Promise.resolve(() => {
                    onText = null;
                });
            }
        },
        show(text) {
            act(() => onText?.(text));
        },
        live: () => onText !== null
    };
}

function setup(options: { camera?: QrCamera; clipboard?: string } = {}) {
    const storage = memoryStorage();
    let paired = 0;
    render(
        <PhoneOriginPairing
            origin={ORIGIN}
            storage={storage}
            camera={options.camera}
            readClipboard={() => Promise.resolve(options.clipboard ?? '')}
            onPaired={() => {
                paired += 1;
            }}
        />
    );
    return { storage, paired: () => paired };
}

describe('PhoneOriginPairing', () => {
    it('keeps the token from a pasted link and hands over to a reload', async () => {
        const h = setup({ clipboard: LINK });
        fireEvent.click(screen.getByTestId('phone-origin-pair-paste'));
        expect(screen.getByTestId('phone-pair-sheet')).toBeTruthy();
        // Only the link: the origin is never in the host list, so it has no name to give.
        expect(screen.queryByTestId('phone-host-name')).toBeNull();

        fireEvent.click(screen.getByTestId('phone-host-paste'));
        await waitFor(() => expect((screen.getByTestId('phone-host-url') as HTMLInputElement).value).toBe(LINK));
        fireEvent.submit(screen.getByTestId('phone-host-form'));

        expect(h.storage.data.get(TOKEN_STORAGE_KEY)).toBe('kd_fresh');
        expect(h.paired()).toBe(1);
        expect(screen.queryByTestId('phone-pair-sheet')).toBeNull();
    });

    it("refuses another Mac's link and keeps nothing", () => {
        const h = setup();
        fireEvent.click(screen.getByTestId('phone-origin-pair-paste'));
        fireEvent.change(screen.getByTestId('phone-host-url'), { target: { value: 'https://laptop.tail1234.ts.net/?token=kd_other' } });
        fireEvent.submit(screen.getByTestId('phone-host-form'));

        expect(screen.getByTestId('phone-host-error').textContent).toContain('that link is for laptop.tail1234.ts.net');
        expect(h.storage.data.has(TOKEN_STORAGE_KEY)).toBe(false);
        expect(h.paired()).toBe(0);
        expect(screen.getByTestId('phone-pair-sheet')).toBeTruthy();
    });

    it('pairs straight from a scanned code, with no second tap', async () => {
        const qr = fakeCamera();
        const h = setup({ camera: qr.camera });
        fireEvent.click(screen.getByTestId('phone-origin-pair-scan'));
        expect(screen.getByTestId('phone-qr-sheet')).toBeTruthy();
        await waitFor(() => expect(qr.live()).toBe(true));

        qr.show(LINK);
        expect(h.storage.data.get(TOKEN_STORAGE_KEY)).toBe('kd_fresh');
        expect(h.paired()).toBe(1);
    });

    it("says so in the form when a scanned code is another Mac's", async () => {
        const qr = fakeCamera();
        const h = setup({ camera: qr.camera });
        fireEvent.click(screen.getByTestId('phone-origin-pair-scan'));
        await waitFor(() => expect(qr.live()).toBe(true));

        qr.show('https://laptop.tail1234.ts.net/?token=kd_other');
        expect(screen.queryByTestId('phone-qr-sheet')).toBeNull();
        expect(screen.getByTestId('phone-host-error').textContent).toContain('laptop.tail1234.ts.net');
        expect(h.paired()).toBe(0);
    });
});

describe('pairingOrigin', () => {
    it("is the page's origin, or the ?daemon= override's", () => {
        expect(pairingOrigin(undefined, { origin: ORIGIN })).toBe(ORIGIN);
        expect(pairingOrigin('http://127.0.0.1:19470/', { origin: ORIGIN })).toBe('http://127.0.0.1:19470');
        expect(pairingOrigin('not a url', { origin: ORIGIN })).toBe(ORIGIN);
    });
});
