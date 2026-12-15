import {STEP_SCHEMA} from './schema';
import type {ScoutAutomation} from '../types';
export function validateAiSteps(steps: unknown, path = 'steps', depth = 0): string[] {
  const problems: string[] = [];
  if (!Array.isArray(steps)) {
    return [`${path} must be a list`];
  }
  if (depth > 3) {
    return [`${path} is nested deeper than 3 levels`];
  }
  steps.forEach((step: unknown, index) => {
    const at = `${path}[${index}]`;
    if (!step || typeof step !== 'object') {
      problems.push(`${at} must be an object`);
      return;
    }
    const record = step as Record<string, unknown>;
    const spec = STEP_SCHEMA[record.type as keyof typeof STEP_SCHEMA];
    if (!spec) {
      problems.push(`${at}.type "${String(record.type)}" is not a known step type`);
      return;
    }
    if (!record.id) {
      problems.push(`${at}.id is required`);
    }
    for (const field of spec.fields) {
      if (field.kind === 'steps') {
        if (record[field.key] !== undefined) {
          problems.push(...validateAiSteps(record[field.key], `${at}.${field.key}`, depth + 1));
        }
        continue;
      }
      const visible = !field.showWhen || Object.entries(field.showWhen).every(([key, expected]) =>
        Array.isArray(expected) ?
          expected.includes(String(record[key])) :
          String(record[key]) === expected);
      if (visible && field.required &&
          (record[field.key] === undefined || record[field.key] === '')) {
        problems.push(`${at}.${field.key} is required`);
      }
    }
  });
  return problems;
}


export type AiEdit = Pick<ScoutAutomation, 'name' | 'description' | 'steps' | 'variables'> & {summary: string; checks: string[]};
export function readAiEdit(value: unknown): AiEdit {
  const a = value as AiEdit | null;
  if (!a || typeof a.name !== 'string' || !a.name.trim() || typeof a.description !== 'string' ||
      typeof a.summary !== 'string' || !Array.isArray(a.checks) || a.checks.some(x => typeof x !== 'string') ||
      !a.variables || Array.isArray(a.variables) || typeof a.variables !== 'object' ||
      Object.values(a.variables).some(x => typeof x !== 'string') || validateAiSteps(a.steps).length) {
    throw new Error('The AI returned an invalid proposal. Nothing was changed.');
  }
  const ids = new Set<string>();
  const walk = (steps: typeof a.steps) => {for (const s of steps) {
    if (typeof s.id !== 'string' || ids.has(s.id)) throw new Error('The proposal has invalid step IDs.');
    ids.add(s.id);
    for (const key of ['then', 'else', 'body']) {const v = (s as unknown as Record<string, unknown>)[key]; if (Array.isArray(v)) walk(v);}
  }};
  walk(a.steps);
  return a;
}
export function applyAiEdit(draft: ScoutAutomation, a: AiEdit): ScoutAutomation {
  // Allowlist: preserve parameters, schedule, identity, tags, notification and all other metadata.
  return {...draft, name: a.name, description: a.description, steps: a.steps, variables: a.variables};
}
export function editDocument(draft: ScoutAutomation) {
  return {name: draft.name, description: draft.description || '', steps: draft.steps,
    variables: Object.fromEntries(Object.entries(draft.variables || {}).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))};
}
