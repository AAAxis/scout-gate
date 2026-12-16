/** Pure client-safe capability mapping. Unknown states never authorize setup. */
export type EnvironmentView = {enabled:boolean;eligible:boolean;canSetup:boolean;environment:{status:string;promptExecutionEnabled:false;privateIp?:string}|null};
export function setupAction(state:EnvironmentView|null):"setup"|"retry"|null {
  if(state?.enabled!==true||state.eligible!==true||state.canSetup!==true)return null;
  if(state.environment?.status==="not_started")return "setup";
  if(state.environment?.status==="provisioning")return "retry";
  return null;
}
