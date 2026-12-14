// The saveToApp step, tested against the real executor.
import {describe, expect, it} from 'vitest';
import schema from '../../electron/automation/step-schema.json';
import {EXECUTORS, rowsToSave, validateSteps} from '../../electron/automation/steps.cjs';
import type {AppRow, SaveToAppStep} from '../../electron/automation/steps.cjs';

type Reply = {added: number; skipped: number; failed: {row: number; why: string}[]};

async function save(step: SaveToAppStep, reply: (rows: AppRow[], call: number) => Reply) {
  const lines: string[] = [];
  const sent: {app: string; table: string; unique: string; rows: AppRow[]}[] = [];
  const out = await EXECUTORS.saveToApp({
    step,
    log: (level, message) => lines.push(`${level}: ${message}`),
    saveToApp: async (request) => {
      sent.push(request);
      return reply(request.rows, sent.length);
    },
  });
  return {lines, sent, out};
}

const people = (count: number) => Array.from({length: count}, (_, i) => ({name: `P${i}`}));

describe('rowsToSave', () => {
  it('takes a list, one object, or only values', () => {
    expect(rowsToSave({rows: [{name: 'A'}, {name: 'B'}]})).toEqual([{name: 'A'}, {name: 'B'}]);
    expect(rowsToSave({rows: {name: 'A'}})).toEqual([{name: 'A'}]);
    expect(rowsToSave({values: {name: 'A'}})).toEqual([{name: 'A'}]);
    expect(rowsToSave({rows: [], values: {source: 'x'}})).toEqual([]);
  });

  it('adds the values to every row', () => {
    expect(rowsToSave({rows: [{name: 'A'}, {name: 'B'}], values: {source: 'x', ' ': 'y'}}))
        .toEqual([{name: 'A', source: 'x'}, {name: 'B', source: 'x'}]);
  });

  it('refuses a list without names, which would land in the wrong column', () => {
    expect(() => rowsToSave({rows: [{name: 'A'}, 'Dana']})).toThrow(/Item 2 .*no named values/);
    expect(() => rowsToSave({rows: 'Dana'})).toThrow(/no named values/);
    expect(() => rowsToSave({})).toThrow(/list to save/);
  });
});

describe('EXECUTORS.saveToApp', () => {
  it('sends long lists in parts and adds up the answers', async () => {
    const {sent, lines, out} = await save(
        {app: 'a1', table: 'leads', unique: 'name', rows: people(450), into: 'saved'},
        (rows) => ({added: rows.length - 1, skipped: 1, failed: []}));
    expect(sent.map((request) => request.rows.length)).toEqual([200, 200, 50]);
    expect(sent[0]).toMatchObject({app: 'a1', table: 'leads', unique: 'name'});
    expect(out?.vars).toEqual({saved: {added: 447, skipped: 3, failed: 0}});
    expect(lines).toEqual(['info: Saved 447 new, 3 already there']);
  });

  it('keeps what was saved and names the row that did not fit', async () => {
    const {lines} = await save({table: 'leads', rows: people(250)}, (rows, call) =>
      call === 1 ? {added: 200, skipped: 0, failed: []} :
        {added: 49, skipped: 0, failed: [{row: 3, why: 'price is not a number'}]});
    expect(lines[1]).toBe('warn: Not saved because they did not fit: 1. Row 203: price is not a number');
  });

  it('fails when nothing could be saved', async () => {
    await expect(save({table: 'leads', rows: people(1)}, () =>
      ({added: 0, skipped: 0, failed: [{row: 1, why: 'phone is missing'}]})))
        .rejects.toThrow('Nothing was saved. Row 1: phone is missing');
  });

  it('says how many went in before the connection broke', async () => {
    await expect(save({table: 'leads', rows: people(300)}, (rows, call) => {
      if (call === 2) throw new Error('No answer');
      return {added: rows.length, skipped: 0, failed: []};
    })).rejects.toThrow('No answer (200 were saved before this.)');
  });

  it('an empty list is a note, not a failure, and sends nothing', async () => {
    const {sent, lines} = await save({table: 'leads', rows: []}, () => ({added: 0, skipped: 0, failed: []}));
    expect(sent).toEqual([]);
    expect(lines[0]).toMatch(/^warn: The list is empty/);
  });
});

describe('validateSteps', () => {
  it('needs a table, and something to save', () => {
    const problems = (step: object) => validateSteps([{id: 's', type: 'saveToApp', ...step}], schema);
    expect(problems({rows: '{{vars.leads}}'})).toEqual(['steps[0].table is required']);
    expect(problems({table: 'leads'})).toEqual(['steps[0] needs rows or values']);
    expect(problems({table: 'leads', values: {name: 'A'}})).toEqual([]);
  });
});
