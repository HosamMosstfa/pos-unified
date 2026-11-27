import { useMemo } from 'react';
import type { Sale, SaleItem } from '../../core/types';
import { formatMoney } from '../../core/money';
import { generateInvoiceTlvBase64, buildQrMatrix } from '../../core/taxAndQr';
import { useSettings } from '../../features/settings/settings-context';

interface ReceiptProps {
  storeName: string;
  sale: Sale | null;
  items: SaleItem[];
  customerName?: string;
  tenderedPiasters?: number;
  changePiasters?: number;
}

export function Receipt80mm({
  storeName,
  sale,
  items,
  customerName,
  tenderedPiasters,
  changePiasters,
}: ReceiptProps) {
  const { settings } = useSettings();

  const displayStoreName = settings.customStoreName.trim() || storeName;

  const qrMatrix = useMemo(() => {
    if (!sale) return null;
    const vatAmountPiasters = sale.vat_piasters ?? 0;
    const tlvBase64 = generateInvoiceTlvBase64({
      sellerName: displayStoreName,
      vatNumber: settings.taxNumber || '000000000000000',
      timestampIso: sale.client_created_at,
      totalWithVat: (sale.total_piasters / 100).toFixed(2),
      vatAmount: (vatAmountPiasters / 100).toFixed(2),
    });
    return buildQrMatrix(tlvBase64);
  }, [sale, displayStoreName, settings.taxNumber]);

  if (!sale) return null;

  const paymentLabel =
    sale.payment_method === 'cash'
      ? 'نقدي (كاش)'
      : sale.payment_method === 'card'
        ? 'بطاقة / إنستاباي'
        : sale.payment_method === 'split'
          ? 'دفع مختلط'
          : 'آجل (على الحساب)';

  const vatAmount = sale.vat_piasters ?? 0;

  return (
    <div id="thermal-receipt-80mm" className="hidden print:block text-black font-sans" dir="rtl">
      <div className="text-center border-b border-dashed border-black pb-2 mb-2">
        <h2 className="text-base font-bold">{displayStoreName}</h2>
        {settings.storeAddress && <p className="text-[11px]">{settings.storeAddress}</p>}
        {settings.storePhone && <p className="text-[11px]">هاتف: {settings.storePhone}</p>}
        {settings.taxNumber && (
          <p className="text-[10px] font-mono">الرقم الضريبي: {settings.taxNumber}</p>
        )}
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
              <td className="text-left py-1">
                {formatMoney(Math.round(item.price_piasters * item.qty))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="border-t border-black pt-2 text-xs space-y-1">
        {sale.discount_piasters > 0 && (
          <>
            <div className="flex justify-between">
              <span>المجموع الفرعي:</span>
              <span>
                {formatMoney(sale.subtotal_piasters)} {settings.currencyLabel}
              </span>
            </div>
            <div className="flex justify-between">
              <span>الخصم:</span>
              <span>
                -{formatMoney(sale.discount_piasters)} {settings.currencyLabel}
              </span>
            </div>
          </>
        )}

        {vatAmount > 0 && (
          <div className="flex justify-between">
            <span>ضريبة القيمة المضافة ({settings.vatPercent}%):</span>
            <span>
              {formatMoney(vatAmount)} {settings.currencyLabel}
            </span>
          </div>
        )}

        <div className="flex justify-between font-bold text-sm">
          <span>الإجمالي المطلوب:</span>
          <span>
            {formatMoney(sale.total_piasters)} {settings.currencyLabel}
          </span>
        </div>

        <div className="flex justify-between">
          <span>طريقة الدفع:</span>
          <span>{paymentLabel}</span>
        </div>

        {typeof tenderedPiasters === 'number' && tenderedPiasters > 0 && (
          <>
            <div className="flex justify-between">
              <span>المدفوع:</span>
              <span>
                {formatMoney(tenderedPiasters)} {settings.currencyLabel}
              </span>
            </div>
            {typeof changePiasters === 'number' && changePiasters > 0 && (
              <div className="flex justify-between font-bold">
                <span>الباقي للعميل:</span>
                <span>
                  {formatMoney(changePiasters)} {settings.currencyLabel}
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {qrMatrix && (
        <div className="flex flex-col items-center justify-center mt-3 pt-2 border-t border-dashed border-black">
          <svg
            width="96"
            height="96"
            viewBox={`0 0 ${qrMatrix.length + 2} ${qrMatrix.length + 2}`}
            shapeRendering="crispEdges"
          >
            <rect width={qrMatrix.length + 2} height={qrMatrix.length + 2} fill="#ffffff" />
            {qrMatrix.map((row, rIdx) =>
              row.map((dark, cIdx) =>
                dark ? (
                  <rect
                    key={`${rIdx}-${cIdx}`}
                    x={cIdx + 1}
                    y={rIdx + 1}
                    width={1}
                    height={1}
                    fill="#000000"
                  />
                ) : null,
              ),
            )}
          </svg>
        </div>
      )}

      <div className="text-center mt-2 text-[11px]">
        <p>{settings.receiptFooter}</p>
      </div>
    </div>
  );
}
