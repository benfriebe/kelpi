/**
 * The daemon run dir, as `kelpi` finds it: a local mirror of `lifecycle/rundir.ts` in
 * `@kelpi/daemon`, which this package does not depend on. `KELPID_RUN_DIR` wins, then the
 * platform default.
 */

import path from 'node:path';

export function resolveRunDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
    const override = env['KELPID_RUN_DIR']?.trim();
    if (override !== undefined && override.length > 0) {
        return path.resolve(override.startsWith('~') ? path.join(home, override.slice(1)) : override);
    }
    if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'kelpid', 'run');
    const xdg = env['XDG_RUNTIME_DIR']?.trim();
    if (xdg !== undefined && xdg.length > 0) return path.join(path.resolve(xdg), 'kelpid');
    return path.join(home, '.local', 'state', 'kelpid', 'run');
}
