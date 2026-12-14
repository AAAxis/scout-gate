// Hand-written declarations for steps.cjs, so the vitest suite under src/ can
// import the real cookie mapper and filter instead of testing a copy. Nothing
// compiles electron/ (see notify.d.cts beside this for the same pattern) --
// change one side of this contract, change the other.

// CDP Storage.getCookies' cookie shape (a subset -- only the fields the
// mapper reads). `expires` is in seconds; -1 means session.
export type CdpCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  expires?: number;
};

// The shape src/lib/cookieFile.ts normalizeCookie() expects on the way in --
// see its header comment for why this contract must not drift.
export type MappedCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: 'strict' | 'lax' | 'no_restriction';
  expirationDate?: number;
};

export function cdpCookieToEntry(cookie: CdpCookie): MappedCookie;

export function filterCookiesByDomain(cookies: CdpCookie[], domain: string | undefined): CdpCookie[];

// Only the saveCookies executor's context is typed here -- the other twelve
// executors have no test importing this module and would need their own
// context shapes to type precisely, which is churn nothing here reads.
export type SaveCookiesContext = {
  cdp: {send(method: 'Storage.getCookies'): Promise<{cookies: CdpCookie[]}>};
  step: {domain?: string};
  log(level: 'info' | 'warn' | 'error', message: string): void;
  saveCookies(cookies: MappedCookie[]): Promise<{saved?: number; set?: string} | undefined>;
};

export type AppRow = Record<string, unknown>;

export type SaveToAppStep = {
  app?: string; table: string; rows?: unknown; values?: Record<string, unknown>;
  unique?: string; into?: string;
};

export type SaveToAppContext = {
  step: SaveToAppStep;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  saveToApp(request: {app: string; table: string; unique: string; rows: AppRow[]}):
    Promise<{added: number; skipped: number; failed: {row: number; why: string}[]}>;
};

export function rowsToSave(step: Partial<SaveToAppStep>): AppRow[];

export const EXECUTORS: Record<string, unknown> & {
  saveToApp(context: SaveToAppContext): Promise<{vars: Record<string, unknown>} | undefined>;
  saveCookies(context: SaveCookiesContext): Promise<undefined>;
};

// Path-addressed problems ("steps[2].selector is required"); empty means valid.
export function validateSteps(steps: unknown, schema: unknown, path?: string, depth?: number): string[];
