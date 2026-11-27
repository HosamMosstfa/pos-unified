export function toPiasters(decimalAmount: number | string): number {
  const numeric = typeof decimalAmount === 'string' ? parseFloat(decimalAmount) : decimalAmount;
  if (Number.isNaN(numeric) || !Number.isFinite(numeric)) return 0;
  return Math.round(numeric * 100);
}

export function formatMoney(piasters: number): string {
  const safe = Math.round(piasters || 0);
  const isNegative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const fraction = String(abs % 100).padStart(2, '0');
  return `${isNegative ? '-' : ''}${whole.toLocaleString('en-US')}.${fraction}`;
}
