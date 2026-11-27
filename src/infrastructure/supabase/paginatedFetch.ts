import { supabase } from './client';

export interface ServerPageResult<T> {
  rows: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface FetchServerPageOptions {
  table: string;
  selectColumns: string;
  storeId: string;
  orderBy: string;
  ascending?: boolean;
  page: number;
  pageSize: number;
  searchColumn?: string;
  searchTerm?: string;
}

const MAX_SAFE_PAGE_SIZE = 100;

export async function fetchServerPage<T>({
  table,
  selectColumns,
  storeId,
  orderBy,
  ascending = false,
  page,
  pageSize,
  searchColumn,
  searchTerm,
}: FetchServerPageOptions): Promise<ServerPageResult<T>> {
  const safeSize = Math.min(MAX_SAFE_PAGE_SIZE, Math.max(5, pageSize));
  const safePage = Math.max(1, page);

  if (!supabase || !navigator.onLine) {
    return { rows: [], totalCount: 0, page: safePage, pageSize: safeSize, totalPages: 1 };
  }

  const from = (safePage - 1) * safeSize;
  const to = from + safeSize - 1;

  let query = supabase
    .from(table)
    .select(selectColumns, { count: 'estimated' })
    .eq('store_id', storeId)
    .order(orderBy, { ascending })
    .range(from, to);

  const cleanSearch = searchTerm?.trim();
  if (searchColumn && cleanSearch) {
    query = query.ilike(searchColumn, `%${cleanSearch}%`);
  }

  const { data, count, error } = await query;
  if (error || !data) {
    return { rows: [], totalCount: 0, page: safePage, pageSize: safeSize, totalPages: 1 };
  }

  const totalCount = count ?? data.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safeSize));

  return {
    rows: data as T[],
    totalCount,
    page: safePage,
    pageSize: safeSize,
    totalPages,
  };
}
