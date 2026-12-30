// Server capability is scoped to the requested workspace and can be missing on
// older servers. Never turn "included" or an omitted browser flag into live
// browser readiness, and never present a local device as Scout Cloud.
export type ExecutionView =
  | {kind: 'loading'}
  | {kind: 'unavailable'}
  | {kind: 'not-included'}
  | {kind: 'paused'}
  | {kind: 'preparing'}
  | {kind: 'ready'; browserAvailable: boolean};

export function executionView(value: unknown): ExecutionView {
  if (!value || typeof value !== 'object') return {kind: 'unavailable'};
  const body = value as Record<string, unknown>;
  if (body.cloudIncluded === false) return {kind: 'not-included'};
  if (body.mode !== 'cloud' || body.cloudIncluded !== true) return {kind: 'unavailable'};
  if (body.state === 'paused') return {kind: 'paused'};
  if (body.state === 'ready') return {kind: 'ready', browserAvailable: body.browserAvailable === true};
  if (['deploy', 'resume', 'starting', 'configure', 'member'].includes(String(body.state))) return {kind: 'preparing'};
  return {kind: 'unavailable'};
}

export function executionLabel(view: ExecutionView): string {
  switch (view.kind) {
    case 'loading': return 'Checking your workspace…';
    case 'not-included': return 'Not included in this workspace';
    case 'unavailable': return 'Cloud status unavailable';
    case 'paused': return 'Cloud paused';
    case 'preparing': return 'Cloud not ready';
    case 'ready': return view.browserAvailable ? 'OpenClaw ready · browser pilot enabled' : 'OpenClaw ready · browser pilot unavailable';
  }
}
