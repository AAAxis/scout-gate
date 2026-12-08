// Hand-written declarations for convert.cjs, so the vitest suite under src/
// can import the real module (the notify.d.cts arrangement). Change one,
// change the other.
type Step = {id: string; type: string; [key: string]: unknown};
type Param = {name: string; label?: string; kind: 'text'; default?: string};
type Action = {kind: string; [key: string]: unknown};

export const SELECT_SCRIPT: string;
export const SYSTEM_PROMPT: string;
export function toSteps(actions: Action[], options?: {profile?: {email?: string} | null}): {steps: Step[]; notes: string[]};
export function actionsForAi(actions: Action[], profile?: {email?: string} | null): Record<string, unknown>[];
export function parseJsonAnswer(text: string): any;
export function checkRefined(answer: unknown, context: {actions: Action[]; draft: Step[]; schema: unknown}): {
  name: string; description: string; steps: Step[]; parameters: Param[]; dropped: string[];
};
export function connectorRefiner(complete: (args: unknown) => Promise<string>): (input: {actions: unknown[]; draft: Step[]}) => Promise<any>;
export function buildAutomation(input: {
  actions: Action[];
  profile?: {email?: string} | null;
  schema: unknown;
  refine: ((input: {actions: unknown[]; draft: Step[]}) => Promise<unknown>) | null;
}): Promise<{name: string; description: string; steps: Step[]; parameters: Param[]; notes: string[]; usedAi: boolean}>;
