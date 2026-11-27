import type { SaleReturn, SaleItem } from '../../core/types';
import { formatMoney } from '../../core/money';
import { useSettings } from '../../features/settings/settings-context';

interface ReturnReceiptProps {
  storeName: string;
  saleReturn: SaleReturn | null;
  exchangeItems?: SaleItem[];
  customerName?: string;
}

export function ReturnReceipt80mm({
  storeName,
  saleReturn,
  exchangeItems = [],
  customerName,
}: ReturnReceiptProps) {
  const { settings } = useSettings();
  if (!saleReturn) return null;

  const displayStoreName = settings.customStoreName.trim() || storeName;
  const isExchange = saleReturn.refund_method === 'exchange' && exchangeItems.length > 0;

  return (
    <div id="thermal-receipt-80mm" className="hidden print:block text-black font-sans" dir="rtl">
      <div className="text-center border-b border-dashed border-black pb-2 mb-2">
        <h2 className="text-base font-bold">{displayStoreName}</h2>
        {settings.storeAddress && <p className="text-[11px]">{settings.storeAddress}</p>}
        {settings.storePhone && <p className="text-[11px]">هاتف: {settings.storePhone}</p>}
        <p className="text-xs font-bold mt-1">
          {isExchange ? 'إيصال استبدال أصناف' : 'إيصال مرتجع مبيعات'}
        </p>
        <p className="text-[11px]">
          التاريخ: {new Date(saleReturn.created_at).toLocaleString('ar-EG')}
        </p>
        <p className="text-[10px]">
          مرجع الفاتورة الأصلية: #{saleReturn.sale_id.slice(0, 8).toUpperCase()}
        </p>
      </div>

      {customerName && (
        <div className="text-xs border-b border-dashed border-black pb-1 mb-2">
          العميل: <strong>{customerName}</strong>
        </div>
      )}

      <p className="text-[11px] font-bold mb-1">الأصناف المرتجعة:</p>
      <table className="w-full text-xs border-collapse mb-2">
        <thead>
          <tr className="border-b border-black">
            <th className="text-right py-1">الصنف</th>
            <th className="text-center py-1">الكمية</th>
            <th className="text-left py-1">القيمة</th>
          </tr>
        </thead>
        <tbody>
          {saleReturn.items.map((item, idx) => (
            <tr key={idx} className="border-b border-dotted border-gray-400">
              <td className="py-1">{item.product_name}</td>
              <td className="text-center py-1">{item.qty}</td>
              <td className="text-left py-1">{formatMoney(item.price_piasters * item.qty)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {isExchange && (
        <>
          <p className="text-[11px] font-bold mt-2 mb-1">الأصناف البديلة:</p>
          <table className="w-full text-xs border-collapse mb-2">
            <thead>
              <tr className="border-b border-black">
                <th className="text-right py-1">الصنف</th>
                <th className="text-center py-1">الكمية</th>
                <th className="text-left py-1">القيمة</th>
              </tr>
            </thead>
            <tbody>
              {exchangeItems.map((item) => (
                <tr key={item.id} className="border-b border-dotted border-gray-400">
                  <td className="py-1">{item.product_name}</td>
                  <td className="text-center py-1">{item.qty}</td>
                  <td className="text-left py-1">{formatMoney(item.price_piasters * item.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className="border-t border-black pt-2 text-xs space-y-1">
        <div className="flex justify-between">
          <span>إجمالي المرتجع:</span>
          <span>
            {formatMoney(saleReturn.return_total_piasters)} {settings.currencyLabel}
          </span>
        </div>

        {isExchange ? (
          <div className="flex justify-between font-bold text-sm">
            <span>
              {saleReturn.net_difference_piasters >= 0
                ? 'الفرق المدفوع من العميل:'
                : 'الفرق المسترد للعميل:'}
            </span>
            <span>
              {formatMoney(Math.abs(saleReturn.net_difference_piasters))} {settings.currencyLabel}
            </span>
          </div>
        ) : (
          <div className="flex justify-between font-bold text-sm">
            <span>طريقة التسوية:</span>
            <span>
              {saleReturn.refund_method === 'cash' ? 'رد نقدي (كاش)' : 'خصم من مديونية العميل'}
            </span>
          </div>
        )}
      </div>

      <div className="text-center border-t border-dashed border-black mt-3 pt-2 text-[11px]">
        <p>{settings.receiptFooter}</p>
      </div>
    </div>
  );
}
