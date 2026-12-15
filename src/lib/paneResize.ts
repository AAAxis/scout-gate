export const boundPane = (value: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, Number.isFinite(value) ? value : min));
export function paneKey(key: string, value: number, min: number, max: number, reverse = false): number | null {
  if (key === 'Home') return min;
  if (key === 'End') return Math.max(min, max);
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  return boundPane(value + (key === 'ArrowRight' ? 16 : -16) * (reverse ? -1 : 1), min, max);
}
