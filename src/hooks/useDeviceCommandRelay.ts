import {useEffect} from 'react';
import {supabase} from '../db/client';
import {native} from '../native';
import {useOrg} from '../org';

export function useDeviceCommandRelay() {
  const {orgId, userId} = useOrg();
  useEffect(() => {
    const client = supabase;
    const execute = native?.runDeviceDiagnostic;
    if (!client || !native?.isRunner || !execute || !orgId || !userId) return;

    const controller = new AbortController();
    const {signal} = controller;
    const workspaceId = orgId;
    let timer: ReturnType<typeof setTimeout>;

    async function listen() {
      try {
        const {data, error} = await client!.rpc('scout_device_command', {
          p_org: workspaceId, p_operation: 'listen',
        }).abortSignal(signal);
        if (error || signal.aborted || !data || typeof data.id !== 'string') return;
        let result: string | null = null;
        if (data.command === 'status' || data.command === 'uptime') {
          result = await execute!(workspaceId, data.command);
        }
        if (signal.aborted) return;
        await client!.rpc('scout_device_command', {
          p_org: workspaceId, p_operation: result ? 'complete' : 'fail', p_job: data.id, p_result: result,
        }).abortSignal(signal);
      } catch {
        // Expired or disconnected jobs are surfaced to the requester.
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void listen(), 8000);
      }
    }
    void listen();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [orgId, userId]);
}
