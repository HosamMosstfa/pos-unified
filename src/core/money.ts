export function toPiasters(decimalAmount: number | string): number {
  const numeric = typeof decimalAmount === 'string' ? parseFloat(decimalAmount) : decimalAmount;
  if (Number.isNaN(numeric) || !Number.isFinite(numeric)) return 0;
  return Math.round(numeric) * 100 || 0;
}

export function formatMoney(piasters: number): string {
  const safe = Math.round((piasters || 0) / 100) || 0;
  return safe.toLocaleString('en-US');
}
