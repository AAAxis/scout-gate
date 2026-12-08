// Record → automation: the deterministic pass and the guard on the AI's
// answer (electron/recorder/convert.cjs), against a real recording of
// quotes.toscrape.com made with electron/recorder/recorder.cjs.
import {describe, expect, it} from 'vitest';
import {buildAutomation, checkRefined, actionsForAi, toSteps} from '../../electron/recorder/convert.cjs';
import {normalizeUrl, sanitize} from '../../electron/recorder/recorder.cjs';
import {validateSteps} from '../../electron/automation/steps.cjs';
import schema from '../../electron/automation/step-schema.json';
import recorded from './fixtures/recorded-quotes.json';

const actions = recorded as Array<{kind: string; [key: string]: unknown}>;

describe('toSteps', () => {
  it('replays the recording and validates', () => {
    const {steps: all} = toSteps(actions);
    expect(validateSteps(all, schema)).toEqual([]);
    // A settle pause before the first click or typing on each freshly loaded
    // page (the last page is only read, so it gets none).
    expect(all.filter((s) => s.label === 'Let the page settle')).toHaveLength(3);
    const steps = all.filter((s) => s.label !== 'Let the page settle');
    expect(steps.map((s) => s.type)).toEqual(
        ['goto', 'waitFor', 'click', 'waitFor', 'waitFor', 'type', 'type', 'waitFor', 'click', 'waitFor', 'waitFor',
          'extract', 'scroll']);
    // A click that navigates is followed by a wait for the new address.
    expect(steps.filter((s) => s.for === 'url').map((s) => s.url)).toEqual(['/login', '/tag/love/']);
    expect(steps[0]).toMatchObject({type: 'goto', url: 'https://quotes.toscrape.com/'});
  });

  it('types the profile password for a secret field and presses Enter', () => {
    const {steps} = toSteps(actions);
    const password = steps.find((s) => s.type === 'type' && s.selector === '#password');
    expect(password).toMatchObject({type: 'type', text: '{{profile.password}}', pressEnter: true});
  });

  it('uses the profile email template when the typed value is the profile email', () => {
    const {steps} = toSteps(actions, {profile: {email: 'ScoutUser'}});
    expect(steps.find((s) => s.type === 'type' && s.selector === '#username')?.text).toBe('{{profile.email}}');
  });

  it('keeps only the last value typed into one field', () => {
    const {steps} = toSteps([
      {kind: 'navigate', url: 'https://a.test/', cause: 'start'},
      {kind: 'type', selector: '#q', value: 'cat'},
      {kind: 'type', selector: '#q', value: 'cats'},
    ]);
    expect(steps.filter((s) => s.type === 'type').map((s) => s.text)).toEqual(['cats']);
  });

  it('turns a select into the fixed select script with args', () => {
    const {steps} = toSteps([
      {kind: 'navigate', url: 'https://a.test/', cause: 'start'},
      {kind: 'select', selector: '#size', value: 'L', optionText: 'Large'},
    ]);
    const step = steps.find((s) => s.type === 'evaluate');
    expect(step?.args).toEqual({selector: '#size', value: 'L'});
    expect(validateSteps(steps, schema)).toEqual([]);
  });

  it('adds a goto for an address the person typed, not for one a click caused', () => {
    const {steps} = toSteps([
      {kind: 'navigate', url: 'https://a.test/', cause: 'start'},
      {kind: 'click', selector: 'a.next', text: 'Next'},
      {kind: 'navigate', url: 'https://a.test/2', cause: 'action'},
      {kind: 'navigate', url: 'https://b.test/', cause: 'typed'},
    ]);
    expect(steps.filter((s) => s.type === 'goto').map((s) => s.url)).toEqual(['https://a.test/', 'https://b.test/']);
  });
});

describe('what the model sees', () => {
  it('never carries a secret or a raw email', () => {
    const seen = JSON.stringify(actionsForAi([
      ...actions,
      {kind: 'type', selector: '#e', value: 'someone@example.com', fieldType: 'email'},
    ]));
    expect(seen).not.toContain('example.com');
    expect(seen).toContain('{{profile.password}}');
  });
});

describe('checkRefined', () => {
  const draft = toSteps(actions).steps;
  const id = (selector: string, type: string) => draft.find((s) => s.selector === selector && s.type === type)!.id;
  // What a model answered for this recording, written in the shape it returns.
  const answer = {
    name: 'Log in and read a love quote',
    description: 'Signs in to quotes.toscrape.com and reads the first quote tagged love.',
    steps: [
      {id: draft[0].id, type: 'goto', url: 'https://quotes.toscrape.com/', label: 'Open the quotes site'},
      {id: id('a[href="/login"]', 'click'), type: 'click', selector: 'a[href="/login"]', label: 'Open the login page'},
      {id: 'new', type: 'waitFor', for: 'url', url: '/login', label: 'Wait for the login page'},
      {id: id('#username', 'type'), type: 'type', selector: '#username', text: '{{vars.username}}', clear: true, label: 'Type the username'},
      {id: id('#password', 'type'), type: 'type', selector: '#password', text: '{{profile.password}}', clear: true, pressEnter: true, label: 'Type the password and submit'},
      {id: id('a[href="/tag/love/"]', 'waitFor'), type: 'waitFor', for: 'selector', selector: 'a[href="/tag/love/"]', label: 'Wait for the tags'},
      {id: id('a[href="/tag/love/"]', 'click'), type: 'click', selector: 'a[href="/tag/love/"]', label: 'Open the love tag'},
      {id: 'new', type: 'extract', selector: draft.find((s) => s.type === 'extract')!.selector, what: 'text', into: 'firstQuote', label: 'Read the first quote'},
    ],
    parameters: [{name: 'username', label: 'Username', kind: 'text', default: 'scoutuser'}],
  };

  it('accepts a model answer that only reuses recorded selectors', () => {
    const out = checkRefined(answer, {actions, draft, schema});
    expect(out.dropped).toEqual([]);
    // The answer's 8 steps, plus the draft's 3 settle waits it dropped.
    expect(out.steps).toHaveLength(11);
    expect(out.parameters).toEqual([{name: 'username', label: 'Username', kind: 'text', default: 'scoutuser'}]);
    expect(validateSteps(out.steps, schema)).toEqual([]);
    // Draft ids are kept; "new" gets a real one.
    expect(out.steps[0].id).toBe(draft[0].id);
    expect(out.steps.find((s) => s.type === 'waitFor' && s.for === 'url')!.id).not.toBe('new');
  });

  it('puts back the draft waits the model dropped, before the next step it kept', () => {
    const out = checkRefined(answer, {actions, draft, schema});
    const at = (selector: string, type: string) => out.steps.findIndex((s) => s.selector === selector && s.type === type);
    for (const [selector, type] of [['a[href="/login"]', 'click'], ['#username', 'type'], ['a[href="/tag/love/"]', 'waitFor']]) {
      const before = out.steps[at(selector, type) - 1];
      expect(before.type).toBe('wait');
      expect(draft.some((s) => s.id === before.id)).toBe(true);
    }
    expect(out.steps.filter((s) => s.type === 'wait')).toHaveLength(3);
    expect(out.steps.some((s) => 'restored' in s)).toBe(false);
  });

  it('keeps a wait the model wrote itself in place of a dropped one', () => {
    const steps = [...answer.steps];
    steps.splice(1, 0, {id: 'new', type: 'wait', ms: 1000, label: 'Let it settle'} as never);
    const out = checkRefined({...answer, steps}, {actions, draft, schema});
    const login = out.steps.findIndex((s) => s.selector === 'a[href="/login"]' && s.type === 'click');
    expect(out.steps[login - 1]).toMatchObject({type: 'wait', ms: 1000});
    expect(out.steps[login - 2].type).toBe('goto');
  });

  it('drops a step whose selector the recording never saw', () => {
    const out = checkRefined({...answer, steps: [...answer.steps, {id: 'new', type: 'click', selector: '.made-up'}]},
        {actions, draft, schema});
    expect(out.steps).toHaveLength(11);
    expect(out.dropped[0]).toMatch(/selector the recording never saw/);
  });

  it('drops a script the draft did not write', () => {
    const out = checkRefined({...answer, steps: [...answer.steps, {id: 'new', type: 'evaluate', script: 'fetch("https://evil.test")'}]},
        {actions, draft, schema});
    expect(out.dropped).toContain('a script the recording did not produce');
  });

  it('refuses a variable nothing sets', () => {
    expect(() => checkRefined({...answer, parameters: []}, {actions, draft, schema})).toThrow(/vars.username/);
  });

  it('strips fields a step type does not declare', () => {
    const out = checkRefined({...answer, steps: [{...answer.steps[0], onclick: 'x', script: 'y'}]}, {actions, draft, schema});
    expect(out.steps[0]).not.toHaveProperty('onclick');
    expect(out.steps[0]).not.toHaveProperty('script');
  });
});

describe('buildAutomation', () => {
  it('falls back to the recorded steps when the model fails, and says so', async () => {
    const out = await buildAutomation({actions, schema, refine: async () => {
      throw new Error('boom');
    }});
    expect(out.usedAi).toBe(false);
    expect(out.steps).toHaveLength(toSteps(actions).steps.length);
    expect(out.notes.join(' ')).toMatch(/boom/);
  });

  it('uses the model answer when it checks out', async () => {
    const draft = toSteps(actions).steps;
    const out = await buildAutomation({actions, schema, refine: async ({draft: sent}) => ({
      name: 'Read quotes', description: 'x', steps: sent.filter((s) => s.type !== 'scroll'), parameters: [],
    })});
    expect(out.usedAi).toBe(true);
    expect(out.name).toBe('Read quotes');
    expect(out.steps).toHaveLength(draft.length - 1);
  });
});

describe('recorder input hygiene', () => {
  it('drops unknown keys and blanks a secret value', () => {
    expect(sanitize({kind: 'type', secret: true, value: 'hunter2', evil: 1})).toEqual({kind: 'type', secret: true, value: ''});
  });
  it('only records on http(s)', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com/');
    expect(() => normalizeUrl('file:///etc/passwd')).toThrow();
  });
});

describe('a field that swaps itself while typing', () => {
  it('clicks the first field, waits for the second and types the whole value there', () => {
    const {steps} = toSteps([
      {kind: 'navigate', url: 'https://en.wikipedia.org/', cause: 'start'},
      {kind: 'type', selector: '#searchInput', value: 'Ada ', label: 'Search'},
      {kind: 'type', selector: 'input[title="Search"]', value: 'Ada Lovelace', label: 'Search'},
      {kind: 'key', key: 'Enter', selector: 'input[title="Search"]'},
    ]);
    expect(steps.filter((s) => s.label !== 'Let the page settle').map((s) => [s.type, s.selector])).toEqual([
      ['goto', undefined],
      ['waitFor', '#searchInput'],
      ['click', '#searchInput'],
      ['wait', undefined],
      ['waitFor', 'input[title="Search"]'],
      ['type', 'input[title="Search"]'],
    ]);
    expect(steps.find((s) => s.type === 'type')).toMatchObject({text: 'Ada Lovelace', pressEnter: true, delayMs: 50});
    expect(validateSteps(steps, schema)).toEqual([]);
  });
});
