import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { UserError } from './errors.js';
/** All DevTally state lives here: devtally.db and an optional config.json. */
export function dataDir() {
    const dir = resolve(process.env.DEVTALLY_HOME || join(homedir(), '.devtally'));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}
const DEFAULTS = {
    /** A gap between two activity signals longer than this is not counted as active time. */
    idleMinutes: 15,
    /** How often the background watcher checks file timestamps. */
    scanIntervalSeconds: 10,
    /** A watched session with no activity for this long ends itself. */
    autoStopMinutes: 120,
};
const MINIMUMS = { idleMinutes: 1, scanIntervalSeconds: 1, autoStopMinutes: 1 };
export function loadConfig() {
    const file = join(dataDir(), 'config.json');
    if (!existsSync(file))
        return { ...DEFAULTS };
    let raw;
    try {
        raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
    catch (e) {
        throw new UserError(`${file} is not valid JSON: ${e.message}`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new UserError(`${file} must contain a JSON object.`);
    }
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.hasOwn(DEFAULTS, key)) {
            throw new UserError(`Unknown setting "${key}" in ${file}. Known settings: ${Object.keys(DEFAULTS).join(', ')}.`);
        }
        const minimum = MINIMUMS[key];
        if (typeof value !== 'number' || value < minimum) {
            throw new UserError(`Setting "${key}" in ${file} must be a number of at least ${minimum}.`);
        }
    }
    return { ...DEFAULTS, ...raw };
}
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const PACKAGE_NAME = pkg.name;
export const VERSION = pkg.version;
