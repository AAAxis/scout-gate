import {useEffect, useState} from 'react';
import {native} from '../native';
import type {ApiState, ResourceState, UpdateState} from '../native';
import type {Toast} from './useToast';

// The three main-process status channels all follow one shape: ask once at
// mount, then subscribe. Written once here instead of three near-identical
// effects.
function useSubscribedState<T>(
    get: (() => Promise<T>) | undefined,
    subscribe: ((listener: (value: T) => void) => () => void) | undefined) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let cancelled = false;
    void get?.().then((next) => {
      if (!cancelled) {
        setValue(next);
      }
    });
    const unsubscribe = subscribe?.((next) => setValue(next));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // The native bridge is a module singleton; these never change identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return [value, setValue] as const;
}

// Whether the browser (Scout Browser) and the local automation API are ready.
export function useResourceStatus(toast: Toast) {
  const [resourceState, setResourceState] = useSubscribedState<ResourceState>(
      native?.getResourceStatus?.bind(native), native?.onResourceState?.bind(native));
  const [apiState] = useSubscribedState<ApiState>(
      native?.getApiStatus?.bind(native), native?.onApiState?.bind(native));

  const {updateMessage, setMessage} = toast;
  useEffect(() => {
    if (resourceState?.browserStatus === 'downloading') {
      const percent = resourceState.progress?.percent ? ` ${resourceState.progress.percent}%` : '';
      setMessage(`Downloading Scout Browser${percent}`);
    } else if (resourceState?.browserStatus === 'installing') {
      setMessage('Installing Scout Browser');
    } else if (resourceState?.browserStatus === 'ready') {
      // Only clear our own progress line -- another action's toast may have
      // landed in the meantime and is not ours to wipe.
      updateMessage((current) =>
        current.startsWith('Downloading Scout Browser') || current === 'Installing Scout Browser' ?
          '' :
          current);
    } else if (resourceState?.browserStatus === 'error') {
      setMessage(resourceState.error || 'Failed to download Scout Browser');
    }
  }, [resourceState, setMessage, updateMessage]);

  return {
    resourceState,
    apiState,
    // Download, update or try again.
    retryBrowserDownload: () => void native?.downloadBrowserResource?.().then(setResourceState),
  };
}

export type UpdateAction = 'check' | 'download' | 'install';

// Launcher self-update: the status the main process reports, what Settings can
// do about it, and which version the corner toast was dismissed for. Per version on purpose -- closing it
// should not hide a later, different update forever.
export function useUpdater(toast: Toast) {
  const [updateState, setUpdateState] = useSubscribedState<UpdateState>(
      native?.getUpdateStatus?.bind(native), native?.onUpdateState?.bind(native));
  const [dismissedVersion, setDismissedVersion] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: UpdateAction) {
    setBusy(true);
    try {
      if (action === 'install') {
        const result = await native?.installUpdate?.();
        // No error: the person chose not to close their open agents.
        if (result?.error) {
          toast.setMessage(result.error);
        }
        return;
      }
      const state = action === 'check' ?
        await native?.checkForUpdates?.() : await native?.downloadUpdate?.();
      if (state) {
        setUpdateState(state);
      }
    } catch (error) {
      toast.setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return {updateState, busy, run, dismissedVersion, setDismissedVersion};
}
