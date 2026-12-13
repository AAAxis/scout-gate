// What an automation's runs collected, as a table to look at or save as Excel,
// CSV or JSON. The website's Dataset view, over the same rows.
import {useEffect, useMemo, useState} from 'react';
import {Download} from 'lucide-react';
import * as db from '../../db';
import {columnsFor, dataset} from '../../lib/runData';
import type {Run} from '../../lib/runData';
import {download} from '../../lib/dataset';
import type {Format} from '../../lib/dataset';
import {RUN_LABEL} from '../../automations/runStatus';
import type {AutomationRun} from '../../types';

const SHOW_LIMIT = 500;
const FORMATS: Array<{key: Format; label: string}> = [
  {key: 'xlsx', label: 'Excel'}, {key: 'csv', label: 'CSV'}, {key: 'json', label: 'JSON'},
];

const stamp = (iso: string | null) => iso ?
  new Date(iso).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '—';
const statusLabel = (status: string | null) =>
  RUN_LABEL[status as AutomationRun['status']] || status || '—';

export function RunResults({orgId, automationId, name}: {orgId: string | null; automationId: string; name: string}) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState('');
  const [runId, setRunId] = useState(''); // '' is every run
  const [hideEmpty, setHideEmpty] = useState(true);
  const [dedupe, setDedupe] = useState(true);
  const [hideConstant, setHideConstant] = useState(true);

  useEffect(() => {
    if (!orgId) {
      setRuns([]);
      return undefined;
    }
    let gone = false;
    db.runs.listResults(orgId, automationId)
        .then((list) => !gone && setRuns(list))
        .catch(() => {
          if (gone) return;
          setError('Could not load the results. Close this and try again.');
          setRuns([]);
        });
    return () => {
      gone = true;
    };
  }, [orgId, automationId]);

  const picked = useMemo(() => (runs || []).filter((run) => !runId || run.id === runId), [runs, runId]);
  const {rows, keys, hasData, constant} = useMemo(() => dataset(picked), [picked]);
  const shown = useMemo(() => {
    const some = hideEmpty ? rows.filter(hasData) : rows;
    if (!dedupe) return some;
    // Runs are newest first, so the copy kept is the latest one.
    const seen = new Set<string>();
    return some.filter((row) => {
      const key = JSON.stringify(row.own.map((column) => [column, row.values[column] ?? '']));
      return seen.has(key) ? false : Boolean(seen.add(key));
    });
  }, [rows, hasData, hideEmpty, dedupe]);
  const columns = useMemo(
      () => columnsFor(hideConstant ? keys.filter((key) => !constant.includes(key)) : keys),
      [keys, constant, hideConstant]);

  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!runs) return <p className="field-hint">Loading…</p>;
  if (!runs.length) return <p className="field-hint">No runs yet. What each run collects shows up here as a table.</p>;
  if (!keys.length) {
    return <p className="field-hint">These runs collected nothing. Add an Extract step with “Store in variable” to collect data.</p>;
  }

  const run = runs.find((item) => item.id === runId);
  const file = `${name || 'automation'} ${run ? (run.started_at || '').slice(0, 16).replace(':', '-') : 'all runs'}`;

  return (
    <div className="run-results">
      <div className="run-results-bar">
        <select aria-label="Run" onChange={(event) => setRunId(event.target.value)} value={runId}>
          <option value="">All runs ({runs.length})</option>
          {runs.map((item) => (
            <option key={item.id} value={item.id}>
              {stamp(item.started_at)} · {item.profile_name || '—'} · {statusLabel(item.status)}
            </option>
          ))}
        </select>
        <label><input checked={hideEmpty} onChange={(event) => setHideEmpty(event.target.checked)} type="checkbox" /> Only rows with data</label>
        <label><input checked={dedupe} onChange={(event) => setDedupe(event.target.checked)} type="checkbox" /> Skip duplicates</label>
        {constant.length > 0 && (
          <label title={constant.join(', ')}>
            <input checked={hideConstant} onChange={(event) => setHideConstant(event.target.checked)} type="checkbox" />
            {' '}Hide {constant.length} unchanging {constant.length === 1 ? 'column' : 'columns'}
          </label>
        )}
        <span className="run-results-export">
          {shown.length} {shown.length === 1 ? 'item' : 'items'}
          {FORMATS.map(({key, label}) => (
            <button
              className="ghost small"
              disabled={!shown.length}
              key={key}
              onClick={() => download(shown, columns, file, key, 'Dataset')}
              title={`Save as ${label}`}
              type="button"
            ><Download size={13} /> {label}</button>
          ))}
        </span>
      </div>
      {!shown.length ? (
        <p className="field-hint">Nothing was collected. Untick “Only rows with data” to see every run.</p>
      ) : (
        <div className="run-results-table">
          <table>
            <thead><tr><th>#</th>{columns.map((column) => <th key={column.head}>{column.head}</th>)}</tr></thead>
            <tbody>
              {shown.slice(0, SHOW_LIMIT).map((row, index) => (
                <tr key={`${row._run.id}:${row._i}`}>
                  <td>{index + 1}</td>
                  {columns.map((column) => {
                    const text = String(column.value(row) ?? '');
                    return <td dir="auto" key={column.head} title={text}>{text || '—'}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown.length > SHOW_LIMIT && <p className="field-hint">Showing the first {SHOW_LIMIT}. Saving a file includes all {shown.length}.</p>}
    </div>
  );
}
