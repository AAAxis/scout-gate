// Where New chat searches, shown inside General. Saved with the person's
// account, where the website's chat reads it.
import {useEffect, useState} from 'react';
import * as db from '../../db';
import {LEAD_NETWORKS} from '../../db/leadJobs';
import type {LeadNetwork} from '../../db/leadJobs';
import {NETWORK_LABEL} from '../../lib/leadProfiles';
import {toggled, USUAL} from '../../lib/searchSettings';
import {useOrg} from '../../org';
import {SettingsGroup, SettingsRow} from '../rows';

export function SearchesSection({onMessage}: {onMessage: (text: string) => void}) {
  const {refreshUser} = useOrg();
  const [sources, setSources] = useState<LeadNetwork[]>(USUAL);
  const [ready, setReady] = useState(false);

  // Asked again each time: it may have been changed on the website.
  useEffect(() => {
    let here = true;
    void db.account.readSearchSources().then((saved) => {
      if (!here || !saved) return;
      setSources(saved);
      setReady(true);
    });
    return () => {
      here = false;
    };
  }, []);

  const save = async (next: LeadNetwork[]) => {
    setSources(next);
    try {
      await refreshUser(await db.account.updateSearchSources(next));
    } catch (error) {
      setSources(sources);
      onMessage(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <SettingsGroup title="Where New chat searches">
      {LEAD_NETWORKS.map((network) => {
        const on = sources.includes(network);
        const last = on && sources.length === 1;
        return (
          <SettingsRow key={network} label={NETWORK_LABEL[network]}>
            <label className="switch" aria-label={`Search ${NETWORK_LABEL[network]}`} title={last ? 'At least one source stays on' : undefined}>
              <input checked={on} disabled={!ready || last} onChange={() => void save(toggled(sources, network))} type="checkbox" />
              <span className="switch-track"><span className="switch-thumb" /></span>
            </label>
          </SettingsRow>
        );
      })}
      <p className="settings-hint">{sources.length * 10} credits per search: 10 for each source. Jobs and places to rent are searched only on Facebook until you change this list.</p>
    </SettingsGroup>
  );
}
