import { ChevronRight, ChevronLeft, ChevronsRight, ChevronsLeft } from 'lucide-react';

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  compact?: boolean;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  compact = false,
}: PaginationBarProps) {
  if (totalItems === 0) return null;

  const from = (page - 1) * pageSize + 1;
  const to = Math.min(totalItems, page * pageSize);

  return (
    <div className="px-3.5 py-2.5 bg-slate-50/90 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
      <div className="flex items-center gap-2">
        <span>
          عرض <strong className="text-slate-800">{from}</strong>–
          <strong className="text-slate-800">{to}</strong> من{' '}
          <strong className="text-slate-800">{totalItems}</strong>
        </span>

        {!compact && onPageSizeChange && (
          <select
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            aria-label="عدد العناصر في الصفحة"
            className="px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
          >
            <option value={10}>10 / صفحة</option>
            <option value={20}>20 / صفحة</option>
            <option value={50}>50 / صفحة</option>
            <option value={100}>100 / صفحة</option>
          </select>
        )}
      </div>

      <div className="flex items-center gap-1">
        {!compact && (
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(1)}
            title="الصفحة الأولى"
            className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-35"
          >
            <ChevronsRight className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          title="السابق"
          className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-35 flex items-center gap-0.5 font-bold"
        >
          <ChevronRight className="w-3.5 h-3.5" />
          {!compact && <span>السابق</span>}
        </button>

        <span className="px-2.5 py-1 font-bold text-slate-800 bg-white border border-slate-200 rounded-lg">
          {page} / {totalPages}
        </span>

        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          title="التالي"
          className="px-2 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-35 flex items-center gap-0.5 font-bold"
        >
          {!compact && <span>التالي</span>}
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>

        {!compact && (
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => onPageChange(totalPages)}
            title="الصفحة الأخيرة"
            className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-35"
          >
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
