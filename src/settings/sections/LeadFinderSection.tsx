// Lead finder, shown inside General.
//
// The searches are queued on scoutweb.one and run by src/hooks/useLeadFinder.ts
// while this app is open, in the agent the search names or the first one whose
// name or tags mention the network.
import {PairingSettings} from '../../outreach/PairingSettings';
import {useOrg} from '../../org';
import {canFindLeads} from '../../plans';
import {SettingsGroup, SettingsRow} from '../rows';

export function LeadFinderSection() {
  const {org} = useOrg();
  return (
    <SettingsGroup title="Lead finder">
      <SettingsRow
        label="Searches from scoutweb.one"
        description={org && canFindLeads(org.plan) ?
          'While Scout Web is open it runs the lead searches your workspace queues on scoutweb.one, one at a time. Each runs in the agent picked for the search, or in one named or tagged after the network, such as "LinkedIn". The agent must be signed in to that network; Reddit also searches signed out.' :
          'The lead finder is included in every plan.'}
      />
      <SettingsRow label="Approved outreach device" description="Explicit owner pairing; no actions on pairing."><PairingSettings /></SettingsRow>
    </SettingsGroup>
  );
}
