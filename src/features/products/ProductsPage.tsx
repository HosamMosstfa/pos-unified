import { useState, type FormEvent, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Package,
  Upload,
  PlusCircle,
  Lock,
  CheckCircle2,
  FileSpreadsheet,
  Search,
  Download,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { useAuth } from '../auth/auth-context';
import type { Product } from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

export function ProductsPage() {
  const { storeId, permissions } = useAuth();
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState('بقالة');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [importStatus, setImportStatus] = useState<string | null>(null);

  const products = useLiveQuery(
    () => db.products.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );

  if (!permissions.canViewCostAndPrices) {
    return (
      <div className="bg-white p-10 rounded-2xl border border-slate-200 text-center max-w-md mx-auto mt-10">
        <Lock className="w-12 h-12 text-amber-500 mx-auto mb-3" />
        <h2 className="font-bold text-lg text-slate-800">غير مصرح للكاشير</h2>
        <p className="text-sm text-slate-500 mt-1">
          شاشة الأصناف وأسعار التكلفة متاحة لصاحب المحل أو مدير الفرع فقط.
        </p>
      </div>
    );
  }

  const handleAddProduct = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !barcode.trim() || !price) return;

    const newProduct: Product = {
      id: crypto.randomUUID(),
      store_id: storeId,
      name: name.trim(),
      category: category.trim() || 'عام',
      barcode: barcode.trim(),
      cost_piasters: toPiasters(cost || 0),
      price_piasters: toPiasters(price),
      min_stock: 5,
      is_active: true,
      updated_at: new Date().toISOString(),
    };

    await db.products.put(newProduct);
    await enqueueOutbox(
      'products',
      newProduct.id,
      newProduct as unknown as Record<string, unknown>,
    );
    void flushOutbox();

    setName('');
    setBarcode('');
    setCost('');
    setPrice('');
    setImportStatus(`تم حفظ الصنف "${newProduct.name}" بنجاح`);
  };

  const handleDownloadSampleCsv = () => {
    const rows = ['name,barcode,cost,price,category'];
    const baseItems = [
      ['حليب كامل الدسم 1 لتر', 'ألبان', 35, 42],
      ['أرز مصري فاخر 1 كجم', 'بقوليات', 28, 34],
      ['زيت طهي 800 مل', 'زيوت', 55, 65],
      ['جبنة بيضاء 500 جم', 'ألبان', 30, 38],
      ['شاي ناعم 250 جم', 'مشروبات', 40, 48],
    ];
    for (let i = 1; i <= 1000; i++) {
      const template = baseItems[i % baseItems.length];
      rows.push(
        `${template[0]} #${i},6229${String(i).padStart(5, '0')},${template[2]},${template[3]},${template[1]}`,
      );
    }
    const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample_1000_products.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCsvUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const startTime = performance.now();
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const now = new Date().toISOString();

    const imported: Product[] = [];
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      if (i === 0 && (cols[0].toLowerCase() === 'name' || cols[0] === 'الاسم')) continue;
      if (cols.length < 4) continue;

      imported.push({
        id: crypto.randomUUID(),
        store_id: storeId,
        name: cols[0],
        barcode: cols[1],
        cost_piasters: toPiasters(cols[2]),
        price_piasters: toPiasters(cols[3]),
        category: cols[4] || 'عام',
        min_stock: 5,
        is_active: true,
        updated_at: now,
      });
    }

    if (imported.length > 0) {
      await db.products.bulkPut(imported);
      for (const prod of imported) {
        await enqueueOutbox('products', prod.id, prod as unknown as Record<string, unknown>);
      }
      void flushOutbox();
      const elapsedSec = ((performance.now() - startTime) / 1000).toFixed(2);
      setImportStatus(`تم استيراد ${imported.length} صنف في ${elapsedSec} ثانية`);
    }
    e.target.value = '';
  };

  const visibleProducts = products.filter(
    (p) => p.name.includes(search.trim()) || p.barcode.includes(search.trim()),
  );

  return (
    <div className="space-y-5">
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-bold text-lg text-slate-800 flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
            استيراد الأصناف دفعة واحدة (CSV)
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            ترتيب الأعمدة: الاسم, الباركود, سعر التكلفة, سعر البيع, التصنيف
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadSampleCsv}
            className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs px-3.5 py-3 rounded-xl inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            تحميل ملف 1000 صنف للتجربة
          </button>
          <label className="cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm px-4 py-3 rounded-xl inline-flex items-center gap-2 shrink-0">
            <Upload className="w-4 h-4" />
            رفع ملف CSV
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleCsvUpload}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {importStatus && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span>{importStatus}</span>
        </div>
      )}

      <form
        onSubmit={handleAddProduct}
        className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm"
      >
        <h3 className="font-bold text-slate-800 mb-3 flex items-center gap-2">
          <PlusCircle className="w-5 h-5 text-emerald-600" />
          إضافة صنف جديد
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <input
            type="text"
            required
            placeholder="اسم الصنف"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm lg:col-span-2"
          />
          <input
            type="text"
            required
            placeholder="الباركود"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm bg-white"
          >
            <option value="بقالة">بقالة</option>
            <option value="ألبان">ألبان</option>
            <option value="بقوليات">بقوليات</option>
            <option value="زيوت">زيوت</option>
            <option value="مشروبات">مشروبات</option>
            <option value="منظفات">منظفات</option>
          </select>
          <input
            type="number"
            step="0.01"
            placeholder="التكلفة (ج.م)"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm"
          />
          <input
            type="number"
            step="0.01"
            required
            placeholder="سعر البيع (ج.م)"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className="p-3 rounded-xl border border-slate-300 text-sm"
          />
        </div>
        <div className="mt-3 flex justify-end">
          <button
            type="submit"
            className="bg-slate-800 hover:bg-slate-900 text-white font-bold text-sm rounded-xl py-2.5 px-6"
          >
            حفظ الصنف
          </button>
        </div>
      </form>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="font-bold text-slate-800 flex items-center gap-2">
            <Package className="w-5 h-5 text-emerald-600" />
            قائمة الأصناف ({products.length})
          </span>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث بالاسم أو الباركود..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pr-9 pl-3 py-2 text-sm border border-slate-300 rounded-xl"
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3.5">اسم الصنف</th>
                <th className="p-3.5">الباركود</th>
                <th className="p-3.5">التصنيف</th>
                <th className="p-3.5">التكلفة</th>
                <th className="p-3.5">سعر البيع</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleProducts.slice(0, 100).map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/80">
                  <td className="p-3.5 font-semibold text-slate-800">{p.name}</td>
                  <td className="p-3.5 font-mono text-xs text-slate-500">{p.barcode}</td>
                  <td className="p-3.5 text-slate-600">{p.category}</td>
                  <td className="p-3.5 text-slate-500">{formatMoney(p.cost_piasters)} ج.م</td>
                  <td className="p-3.5 font-bold text-emerald-700">
                    {formatMoney(p.price_piasters)} ج.م
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
