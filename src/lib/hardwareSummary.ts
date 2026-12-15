/** UI inventory only: the cloud card is not part of the Android phone quota. */
export function hardwareSummary(count: number | null, limit: number, loadFailed: boolean) {
  const phones = count === null
    ? (loadFailed ? 'Android phones unavailable' : 'Loading Android phones…')
    : `${count === 0 ? 'No' : count} Android phone${count === 1 ? '' : 's'}${loadFailed ? ' (last known)' : ''}`;
  return {
    summary: `Linux · ${phones} · This machine · Windows Worker`,
    canAddPhone: count === 0 && !loadFailed && Number.isFinite(limit) && limit > 0,
  };
}
