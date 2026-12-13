// Credits in Settings > Plan & usage: what is left, buying more (on the
// website) and the last things they went on.
import {useEffect, useState} from 'react';
import {Coins, ExternalLink} from 'lucide-react';
import * as db from '../../db';
import type {CreditEntry, Wallet} from '../../db/credits';
import {formatDate} from '../../lib/text';
import {SettingsGroup, SettingsRow} from '../rows';

// The website's words for each reason (its AppShell.tsx).
const REASON: Record<string, string> = {
  grant: 'Monthly credits', expire: 'Unused monthly credits expired', pack: 'Credit pack', search: 'Lead search',
  lead: 'Lead found', draft: 'AI-written text', page: 'Web page', image: 'Picture', video: 'Video',
  refund: 'Refund', admin: 'Adjustment',
};
const count = (value: number) => value.toLocaleString('en-US');
const FIRST = 8;

export function CreditsGroup({orgId, onBuy}: {orgId: string | null; onBuy: () => void}) {
  const [wallet, setWallet] = useState<Wallet | null | undefined>(undefined);
  const [entries, setEntries] = useState<CreditEntry[]>([]);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);

  useEffect(() => {
    setWallet(undefined);
    setEntries([]);
    if (!orgId) return undefined;
    let gone = false;
    const load = () => Promise.all([db.credits.wallet(orgId), db.credits.history(orgId)]).then(([left, list]) => {
      if (gone) return;
      setWallet(left);
      setEntries(list);
      setFailed(false);
    }, () => {
      if (!gone) setFailed(true);
    });
    void load();
    // Back from buying some on the website.
    const again = () => void load();
    window.addEventListener('focus', again);
    return () => {
      gone = true;
      window.removeEventListener('focus', again);
    };
  }, [orgId]);

  const monthly = wallet?.monthly ?? 0;
  const extra = wallet?.extra ?? 0;
  const renews = formatDate(wallet?.periodEnd);
  return (
    <SettingsGroup title="Credits">
      <SettingsRow
        description={failed ? 'Could not load your credits. Check your connection.' : wallet === undefined ? 'Loading…' : (
          <>
            {count(monthly)} of {count(wallet?.monthlyGrant ?? 0)} monthly{renews ? `, renews ${renews}` : ''}
            {extra > 0 && ` · ${count(extra)} that never expire`}
          </>
        )}
        icon={<Coins size={16} strokeWidth={1.75} />}
        label={wallet === undefined ? 'Credits left' : `${count(monthly + extra)} credits left`}
      >
        <button onClick={onBuy} type="button"><ExternalLink size={15} /> Buy credits</button>
      </SettingsRow>
      {entries.length > 0 && (
        <div className="credit-history">
          <table>
            <thead><tr><th>What</th><th>When</th><th>Credits</th></tr></thead>
            <tbody>
              {(all ? entries : entries.slice(0, FIRST)).map((entry) => (
                <tr key={entry.id}>
                  <td>{REASON[entry.reason] ?? entry.reason}</td>
                  <td>{new Date(entry.created_at).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})}</td>
                  <td className={entry.delta > 0 ? 'is-plus' : undefined}>{entry.delta > 0 ? '+' : ''}{count(entry.delta)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {entries.length > FIRST && (
            <button className="ghost small" onClick={() => setAll(!all)} type="button">{all ? 'Show less' : `Show the last ${entries.length}`}</button>
          )}
        </div>
      )}
    </SettingsGroup>
  );
}
