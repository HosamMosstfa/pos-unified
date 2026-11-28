import type { CurrencyCode } from './types';

let activeCurrency: CurrencyCode = 'EGP';

export function setActiveCurrency(currency: CurrencyCode): void {
  activeCurrency = currency;
}

export function getActiveCurrency(): CurrencyCode {
  return activeCurrency;
}

export function getCurrencyStep(currency: CurrencyCode = activeCurrency): string {
  return currency === 'SAR' ? '0.01' : '0.25';
}

export function snapPiasters(rawPiasters: number, currency: CurrencyCode = activeCurrency): number {
  if (!Number.isFinite(rawPiasters)) return 0;
  if (currency === 'EGP') {
    return Math.round(rawPiasters / 25) * 25;
  }
  return Math.round(rawPiasters);
}

export function toPiasters(
  decimalAmount: number | string,
  currency: CurrencyCode = activeCurrency,
): number {
  const numeric = typeof decimalAmount === 'string' ? parseFloat(decimalAmount) : decimalAmount;
  if (Number.isNaN(numeric) || !Number.isFinite(numeric)) return 0;
  const raw = Math.round(numeric * 100);
  return snapPiasters(raw, currency);
}

export function formatMoney(piasters: number, currency: CurrencyCode = activeCurrency): string {
  const snapped = snapPiasters(piasters || 0, currency);
  const amount = snapped / 100;
  if (snapped % 100 === 0) {
    return amount.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
  }
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
