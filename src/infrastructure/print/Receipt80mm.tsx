import type { Sale, SaleItem } from '../../core/types';
import { formatMoney } from '../../core/money';
import { useSettings } from '../../features/settings/settings-context';

interface ReceiptProps {
  storeName: string;
  sale: Sale | null;
  items: SaleItem[];
  customerName?: string;
}

export function Receipt80mm({ storeName, sale, items, customerName }: ReceiptProps) {
  const { settings } = useSettings();
  if (!sale) return null;

  const displayStoreName = settings.customStoreName.trim() || storeName;

  return (
    <div id="thermal-receipt-80mm" className="hidden print:block text-black font-sans" dir="rtl">
      <div className="text-center border-b border-dashed border-black pb-2 mb-2">
        <h2 className="text-base font-bold">{displayStoreName}</h2>
        {settings.storeAddress && <p className="text-[11px]">{settings.storeAddress}</p>}
        {settings.storePhone && <p className="text-[11px]">هاتف: {settings.storePhone}</p>}
        <p className="text-[11px] mt-1">
          التاريخ: {new Date(sale.client_created_at).toLocaleString('ar-EG')}
        </p>
        <p className="text-[10px]">رقم الفاتورة: #{sale.id.slice(0, 8).toUpperCase()}</p>
      </div>

      {customerName && (
        <div className="text-xs border-b border-dashed border-black pb-1 mb-2">
          العميل: <strong>{customerName}</strong>
        </div>
      )}

      <table className="w-full text-xs border-collapse mb-2">
        <thead>
          <tr className="border-b border-black">
            <th className="text-right py-1">الصنف</th>
            <th className="text-center py-1">الكمية</th>
            <th className="text-left py-1">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="border-b border-dotted border-gray-400">
              <td className="py-1">{item.product_name}</td>
              <td className="text-center py-1">{item.qty}</td>
              <td className="text-left py-1">{formatMoney(item.price_piasters * item.qty)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="border-t border-black pt-2 text-xs space-y-1">
        <div className="flex justify-between font-bold text-sm">
          <span>الإجمالي المطلوب:</span>
          <span>
            {formatMoney(sale.total_piasters)} {settings.currencyLabel}
          </span>
        </div>
        <div className="flex justify-between">
          <span>طريقة الدفع:</span>
          <span>{sale.payment_method === 'cash' ? 'نقدي (كاش)' : 'آجل (على الحساب)'}</span>
        </div>
      </div>

      <div className="text-center border-t border-dashed border-black mt-3 pt-2 text-[11px]">
        <p>{settings.receiptFooter}</p>
      </div>
    </div>
  );
}
