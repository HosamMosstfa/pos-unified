import { useState, useDeferredValue } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';

interface UsePaginatedSourceOptions<T> {
  pageSize?: number;
  searchQuery?: string;
  /** دالة الاستعلام المفهرس في حالة عدم وجود نص بحث (تستخدم offset + limit مباشرة في IndexedDB) */
  queryPage: (offset: number, limit: number) => Promise<T[]>;
  /** دالة حساب إجمالي عدد السجلات المفهرس */
  countTotal: () => Promise<number>;
  /** دالة البحث المفلتر عند إدخال نص بحث */
  searchItems?: (deferredQuery: string) => Promise<T[]>;
  deps: unknown[];
}

export function usePaginatedDexie<T>({
  pageSize = 15,
  searchQuery = '',
  queryPage,
  countTotal,
  searchItems,
  deps,
}: UsePaginatedSourceOptions<T>) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(pageSize);

  // تأجيل البحث حتى لا يسبب أي بطء أثناء الكتابة السريعة
  const deferredQuery = useDeferredValue(searchQuery.trim());
  const isSearching = deferredQuery.length > 0 && Boolean(searchItems);

  const result = useLiveQuery(
    async () => {
      if (isSearching && searchItems) {
        const matched = await searchItems(deferredQuery);
        const total = matched.length;
        const totalPages = Math.max(1, Math.ceil(total / size));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * size;
        return {
          items: matched.slice(start, start + size),
          total,
          totalPages,
          currentPage: safePage,
        };
      }

      const total = await countTotal();
      const totalPages = Math.max(1, Math.ceil(total / size));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * size;
      const items = await queryPage(offset, size);

      return {
        items,
        total,
        totalPages,
        currentPage: safePage,
      };
    },
    [page, size, deferredQuery, ...deps],
    {
      items: [] as T[],
      total: 0,
      totalPages: 1,
      currentPage: 1,
    },
  );

  const handleSetPageSize = (nextSize: number) => {
    setSize(nextSize);
    setPage(1);
  };

  return {
    items: result.items,
    totalItems: result.total,
    totalPages: result.totalPages,
    page: result.currentPage,
    pageSize: size,
    setPage,
    setPageSize: handleSetPageSize,
    isPendingSearch: searchQuery.trim() !== deferredQuery,
  };
}
