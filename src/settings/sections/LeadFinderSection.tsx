// Lead finder, shown inside General: which browser profile searches each
// network on this computer.
//
// The searches themselves are queued on scoutweb.one and run by
// src/hooks/useLeadFinder.ts while this app is open. Without a choice here the
// first profile whose name or tags mention the network is used.
import {useState} from 'react';
import {LEAD_NETWORKS} from '../../db/leadJobs';
import type {LeadNetwork} from '../../db/leadJobs';
import {
  NETWORK_LABEL, pickLeadProfile, readLeadProfileDefaults, writeLeadProfileDefaults,
} from '../../lib/leadProfiles';
import {useOrg} from '../../org';
import {canFindLeads} from '../../plans';
import {useWorkspace} from '../../workspace/WorkspaceProvider';
import {SettingsGroup, SettingsRow} from '../rows';


export function LeadFinderSection() {
  const org = useOrg();
  const {data} = useWorkspace();
  const orgId = org.orgId;
  const [defaults, setDefaults] = useState(() => readLeadProfileDefaults(orgId));
  const profiles = data.state.profiles.filter((profile) => !profile.deleted_at);
  const eligible = Boolean(org.org && canFindLeads(org.org.plan));

  function choose(network: LeadNetwork, profileId: string) {
    if (!orgId) {
      return;
    }
    const next = {...defaults};
    if (profileId) {
      next[network] = profileId;
    } else {
      delete next[network];
    }
    writeLeadProfileDefaults(orgId, next);
    setDefaults(next);
  }

  return (
    <>
      <SettingsGroup title="Lead finder">
        <SettingsRow
          label="Searches from scoutweb.one"
          description={eligible ?
            'While Scout Web is open it runs the lead searches your workspace queues on scoutweb.one, one at a time, in the agent chosen below. The agent must be signed in to that network; Reddit also searches signed out.' :
            'The lead finder is included in every plan.'}
        />
      </SettingsGroup>
      <SettingsGroup title="Agent per network">
        {LEAD_NETWORKS.map((network) => {
          const auto = pickLeadProfile(profiles, network, {});
          return (
            <SettingsRow
              key={network}
              label={NETWORK_LABEL[network]}
              description={defaults[network] ? undefined : auto ?
                `Automatic: ${auto.name}` :
                `Automatic: none yet. Name or tag an agent "${NETWORK_LABEL[network]}", or pick one.`}
            >
              <select
                aria-label={`Agent for ${NETWORK_LABEL[network]} searches`}
                onChange={(event) => choose(network, event.target.value)}
                value={defaults[network] && profiles.some((p) => p.id === defaults[network]) ?
                  defaults[network] : ''}
              >
                <option value="">Automatic</option>
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>{profile.name}</option>
                ))}
              </select>
            </SettingsRow>
          );
        })}
      </SettingsGroup>
    </>
  );
}
