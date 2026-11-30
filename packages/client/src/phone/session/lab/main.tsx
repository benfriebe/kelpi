/**
 * Entry for the phone session lab (`./index.html`). DEV ONLY: nothing in the app imports this, and
 * the production build does not list the page, so it is served by `vite dev` and nowhere else.
 *
 * It connects to the same daemon the dev app does (same origin, the `?token=` the dev server
 * printed or the one the app remembered) with its own runtime, reports nothing to the daemon
 * (no focus, no visible panes), and renders `PhoneSessionLab`. On a desktop window it renders a
 * note and connects to nothing: the components it shows are phone-only (`chrome/form-factor.ts`),
 * and `?form=phone` is how a desktop browser asks to be treated as one.
 */

import { createRoot } from 'react-dom/client';

import { resolveDaemonTarget } from '../../../app/config';
import { currentFormFactor } from '../../../chrome/form-factor';
import { createKelpiRuntime } from '../../../state';
import { loadTerminalFonts } from '../../../terminal';
import '../../../styles.css';
import { PhoneSessionLab, labOptions } from './PhoneSessionLab';

const container = document.getElementById('root');

if (container !== null) {
    const root = createRoot(container);
    if (currentFormFactor() !== 'phone') {
        root.render(
            <p style={{ padding: 24, fontFamily: 'system-ui', color: '#9A9AA0' }}>
                The phone lab only renders at phone size. Open it on a phone, or add <code>&amp;form=phone</code> to the address.
            </p>
        );
    } else {
        void loadTerminalFonts();
        const target = resolveDaemonTarget();
        const runtime = createKelpiRuntime({
            url: target.url,
            token: target.token,
            client: { kind: 'browser', name: 'kelpi-phone-lab' },
            notifications: null
        });
        runtime.connect();
        root.render(<PhoneSessionLab runtime={runtime} options={labOptions(location.search)} />);
    }
}
