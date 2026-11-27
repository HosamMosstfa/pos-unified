import type { Product } from '../../core/types';
import { formatMoney } from '../../core/money';
import { useSettings } from '../../features/settings/settings-context';

interface BarcodeLabelProps {
  storeName: string;
  product: Product | null;
}

export function BarcodeLabel50x25({ storeName, product }: BarcodeLabelProps) {
  const { settings } = useSettings();
  if (!product) return null;

  const displayStoreName = settings.customStoreName.trim() || storeName;

  return (
    <div
      id="barcode-sticker-label"
      className="hidden print:flex flex-col items-center justify-center text-center text-black font-sans p-2"
      dir="rtl"
    >
      <p className="text-[10px] font-bold truncate max-w-full">{displayStoreName}</p>
      <p className="text-xs font-extrabold truncate max-w-full my-0.5">{product.name}</p>
      <div className="border-y border-black px-3 py-0.5 my-0.5 font-mono text-xs tracking-widest font-bold">
        *{product.barcode}*
      </div>
      <div className="flex items-center justify-between w-full text-[11px] font-extrabold px-2">
        <span>
          السعر: {formatMoney(product.price_piasters)} {settings.currencyLabel}
        </span>
        {product.expiry_date && <span className="text-[9px]">EXP: {product.expiry_date}</span>}
      </div>
    </div>
  );
}
