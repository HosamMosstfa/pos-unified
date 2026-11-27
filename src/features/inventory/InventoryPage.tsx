import { useState, useMemo, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Warehouse, ArrowDownToLine, ClipboardCheck, AlertTriangle } from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { useAuth } from '../auth/auth-context';
import type { StockMovement } from '../../core/types';

export function InventoryPage() {
  const { storeId } = useAuth();
  const [selectedProductId, setSelectedProductId] = useState('');
  const [mode, setMode] = useState<'purchase' | 'audit'>('purchase');
  const [qtyInput, setQtyInput] = useState('');
  const [note, setNote] = useState('');

  const products = useLiveQuery(
    () => db.products.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const movements = useLiveQuery(
    () => db.stock_movements.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );

  const stockByProduct = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of movements) {
      map[m.product_id] = (map[m.product_id] ?? 0) + m.qty_delta;
    }
    return map;
  }, [movements]);

  const handleStockAction = async (e: FormEvent) => {
    e.preventDefault();
    const numericQty = parseInt(qtyInput, 10);
    if (!selectedProductId || Number.isNaN(numericQty)) return;

    const currentStock = stockByProduct[selectedProductId] ?? 0;
    const qtyDelta = mode === 'purchase' ? Math.abs(numericQty) : numericQty - currentStock;

    if (qtyDelta === 0) return;

    const movement: StockMovement = {
      id: crypto.randomUUID(),
      store_id: storeId,
      product_id: selectedProductId,
      type: mode === 'purchase' ? 'purchase' : 'adjustment',
      qty_delta: qtyDelta,
      note:
        note.trim() ||
        (mode === 'purchase'
          ? 'استلام بضاعة مورد'
          : `جرد سريع (الفرق: ${qtyDelta > 0 ? `+${qtyDelta}` : qtyDelta})`),
      created_at: new Date().toISOString(),
    };

    await db.stock_movements.put(movement);
    await enqueueOutbox(
      'stock_movements',
      movement.id,
      movement as unknown as Record<string, unknown>,
    );
    void flushOutbox();

    setQtyInput('');
    setNote('');
  };

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleStockAction}
        className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold text-lg text-slate-800 flex items-center gap-2">
            <Warehouse className="w-5 h-5 text-emerald-600" />
            حركة المخزون والجرد السريع
          </h2>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode('purchase')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 border ${
                mode === 'purchase'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 text-slate-700 border-slate-300'
              }`}
            >
              <ArrowDownToLine className="w-4 h-4" />
              استلام بضاعة واردة
            </button>
            <button
              type="button"
              onClick={() => setMode('audit')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 border ${
                mode === 'audit'
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-700 border-slate-300'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              جرد سريع (تسوية)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <select
            required
            value={selectedProductId}
            onChange={(e) => setSelectedProductId(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm bg-white"
          >
            <option value="">-- اختر الصنف --</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (الرصيد: {stockByProduct[p.id] ?? 0})
              </option>
            ))}
          </select>

          <input
            type="number"
            required
            placeholder={mode === 'purchase' ? 'الكمية المستلمة' : 'العدد الفعلي على الرف'}
            value={qtyInput}
            onChange={(e) => setQtyInput(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm"
          />

          <input
            type="text"
            placeholder="ملاحظة (اختياري)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm"
          />

          <button
            type="submit"
            className="bg-slate-800 hover:bg-slate-900 text-white font-bold text-sm rounded-xl py-3 px-4"
          >
            {mode === 'purchase' ? 'إضافة للرصيد' : 'اعتماد فرق الجرد'}
          </button>
        </div>
      </form>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 font-bold text-slate-800">
          أرصدة المخزن الحالية (محسوبة من مجموع الحركات)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3.5">الصنف</th>
                <th className="p-3.5">الباركود</th>
                <th className="p-3.5">الرصيد الحالي</th>
                <th className="p-3.5">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.map((p) => {
                const stock = stockByProduct[p.id] ?? 0;
                const isLow = stock <= p.min_stock;
                return (
                  <tr key={p.id}>
                    <td className="p-3.5 font-semibold text-slate-800">{p.name}</td>
                    <td className="p-3.5 font-mono text-xs text-slate-500">{p.barcode}</td>
                    <td className="p-3.5 font-bold text-base">{stock}</td>
                    <td className="p-3.5">
                      {isLow ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          نواقص (حد الطلب {p.min_stock})
                        </span>
                      ) : (
                        <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
                          متوفر
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
