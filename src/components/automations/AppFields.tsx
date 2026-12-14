// The two fields of a "Save to app" step whose choices live on the website: the
// apps this workspace built in New chat, and the tables of the chosen one.
import {useEffect, useId, useState} from 'react';
import {Field} from '../ui/Field';
import {native} from '../../native';
import {useOrg} from '../../org';
import {supabase} from '../../supabase';
import type {FieldSpec} from '../../automations/schema';
import type {AppTable, BuiltApp} from '../../native';

type Answer = {apps?: BuiltApp[]; tables?: AppTable[]; message?: string};

// Null while asking. `app` undefined asks for the apps, else for that app's tables.
function useApps(app?: string): Answer | null {
  const {org} = useOrg();
  const orgId = org?.id || '';
  const key = `${orgId}/${app ?? 'all'}`;
  const [got, setGot] = useState<{key: string; answer: Answer} | null>(null);
  useEffect(() => {
    let open = true;
    void (async () => {
      const token = (await supabase?.auth.getSession())?.data.session?.access_token || '';
      const out = await native?.appsApi?.({token, orgId, app});
      const answer = out?.ok && out.body ? out.body :
        {message: out?.body?.message || 'Couldn’t read your apps.'};
      if (open) setGot({key, answer});
    })();
    return () => {
      open = false;
    };
  }, [key, orgId, app]);
  return got?.key === key ? got.answer : null;
}

export function AppPicker({field, value, onChange}: {
  field: FieldSpec;
  value: string;
  onChange: (next: unknown) => void;
}) {
  const answer = useApps();
  const apps = answer?.apps || [];
  const none = !answer ? 'Loading your apps…' :
    answer.message ? answer.message :
    apps.length === 0 ? 'No apps yet. Build one in New chat.' :
    apps.length === 1 ? `${apps[0].title} (your only app)` :
    'Choose an app';
  return (
    <Field label={field.label} hint={field.hint}>
      <select value={value} onChange={(event) => onChange(event.target.value || undefined)}>
        <option value="">{none}</option>
        {apps.map((app) => <option key={app.id} value={app.id}>{app.title}</option>)}
        {/* Deleted, or the list did not load: keep showing that one is chosen. */}
        {value && !apps.some((app) => app.id === value) && (
          <option value={value}>{answer?.apps ? 'Missing app' : 'Chosen app'}</option>
        )}
      </select>
    </Field>
  );
}

export function AppTableField({field, app, value, onChange}: {
  field: FieldSpec;
  app: string;
  value: string;
  onChange: (next: unknown) => void;
}) {
  const answer = useApps(app);
  const tables = answer?.tables || [];
  const table = tables.find((entry) => entry.name === value);
  const listId = useId();
  const hint = table ?
    `Columns: ${table.columns.map((column) => column.name + (column.needed ? ' (needed)' : '')).join(', ')}` :
    tables.length > 0 ? `Tables: ${tables.map((entry) => entry.name).join(', ')}` :
    answer?.message;
  return (
    <Field label={field.required ? `${field.label} *` : field.label} hint={hint}>
      <input
        list={listId}
        value={value}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={listId}>
        {tables.map((entry) => <option key={entry.name} value={entry.name} />)}
      </datalist>
    </Field>
  );
}
