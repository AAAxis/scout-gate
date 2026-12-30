import {useEffect, useState} from 'react';
import {Cloud, Monitor} from 'lucide-react';
import {native} from '../../native';
import {supabase} from '../../supabase';
import {useOrg} from '../../org';
import {executionLabel, executionView, type ExecutionView} from '../../lib/executionPresentation';
import {SettingsGroup, SettingsRow, SettingsValue} from '../rows';

export function ExecutionSection({onOpenChat}: {onOpenChat: () => void}) {
  const {orgId} = useOrg();
  const [view, setView] = useState<ExecutionView>({kind: 'loading'});
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let current = true;
    setView({kind: 'loading'});
    async function check() {
      try {
        const token = (await supabase?.auth.getSession())?.data.session?.access_token;
        if (!current) return;
        if (!token || !orgId || !native?.cloudExecutionStatus) throw Error('Unavailable');
        const result = await native.cloudExecutionStatus({token, orgId});
        if (current) setView(result.ok ? executionView(result.body) : {kind: 'unavailable'});
      } catch {
        if (current) setView({kind: 'unavailable'});
      }
    }
    void check();
    return () => {current = false;};
  }, [orgId, refresh]);

  return (
    <>
      <SettingsGroup title="Scout Cloud">
        <SettingsRow
          icon={<Cloud size={16} />}
          label="Hosted OpenClaw"
          description="Runs in Scout Cloud without keeping this computer open. Choose Scout Cloud as the execution connection in New chat."
          wide
        >
          <p role="status">{executionLabel(view)}</p>
          <button className="ghost" disabled={view.kind === 'loading'} onClick={() => setRefresh(n => n + 1)} type="button">Refresh status</button>
        </SettingsRow>
        <SettingsRow
          label="Scout Browser · Cloudflare Browser Run"
          description={view.kind === 'ready' && view.browserAvailable ?
            'Hosted browser pilot configured for this workspace. Read explicit public HTTPS pages in New chat using /browse https://example.com. No local browser download. Interactive control, sign-in and form submission are not part of this pilot.' :
            'Hosted browser pilot is not confirmed for this workspace. When enabled, it reads public HTTPS pages without a local browser. It does not use your local profiles or sessions.'}
          wide
        >
          <button onClick={onOpenChat} type="button">Open New chat</button>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Scout Desktop">
        <SettingsRow
          icon={<Monitor size={16} />}
          label="This computer"
          description="User-managed local execution. Desktop agents use your local browser profiles, files, applications and logged-in sessions. Keep the desktop app open for local jobs."
        >
          <SettingsValue>Local device</SettingsValue>
        </SettingsRow>
        <SettingsRow
          label="Local Scout Browser"
          description="Install the desktop browser only for the local agents that need it. It is separate from the hosted Scout Cloud browser."
        />
      </SettingsGroup>
    </>
  );
}
