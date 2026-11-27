import Dexie, { type Table } from 'dexie';
import type {
  Product,
  Sale,
  SaleItem,
  SaleReturn,
  Payment,
  StockMovement,
  Customer,
  CustomerLedgerEntry,
  Supplier,
  PurchaseInvoice,
  SupplierLedgerEntry,
  Shift,
  ShiftExpense,
  OutboxItem,
} from '../../core/types';

export const DEFAULT_STORE_ID = '11111111-1111-1111-1111-111111111111';

export class UnifiedPosDB extends Dexie {
  products!: Table<Product, string>;
  sales!: Table<Sale, string>;
  sale_items!: Table<SaleItem, string>;
  sale_returns!: Table<SaleReturn, string>;
  payments!: Table<Payment, string>;
  stock_movements!: Table<StockMovement, string>;
  customers!: Table<Customer, string>;
  customer_ledger!: Table<CustomerLedgerEntry, string>;
  suppliers!: Table<Supplier, string>;
  purchase_invoices!: Table<PurchaseInvoice, string>;
  supplier_ledger!: Table<SupplierLedgerEntry, string>;
  shifts!: Table<Shift, string>;
  shift_expenses!: Table<ShiftExpense, string>;
  outbox!: Table<OutboxItem, string>;

  constructor() {
    super('UnifiedPosOfflineDB');
    this.version(1).stores({
      products: 'id, store_id, barcode, name, category',
      sales: 'id, store_id, shift_id, customer_id, sync_status, client_created_at',
      sale_items: 'id, store_id, sale_id, product_id',
      payments: 'id, store_id, sale_id, customer_id',
      stock_movements: 'id, store_id, product_id, type, created_at',
      customers: 'id, store_id, phone, name',
      customer_ledger: 'id, store_id, customer_id, created_at',
      shifts: 'id, store_id, status, opened_at',
      outbox: 'id, table, record_id, created_at',
    });

    this.version(2).stores({
      shift_expenses: 'id, store_id, shift_id, created_at',
    });

    this.version(3).stores({
      sale_returns: 'id, store_id, sale_id, shift_id, customer_id, created_at',
    });

    this.version(4).stores({
      suppliers: 'id, store_id, name, phone',
      purchase_invoices: 'id, store_id, supplier_id, invoice_number, created_at',
      supplier_ledger: 'id, store_id, supplier_id, purchase_invoice_id, created_at',
    });

    this.version(5).stores({
      products: 'id, store_id, barcode, name, category, [store_id+name], [store_id+updated_at]',
      sales:
        'id, store_id, shift_id, customer_id, sync_status, client_created_at, [store_id+client_created_at]',
      sale_items: 'id, store_id, sale_id, product_id, [store_id+sale_id]',
      sale_returns:
        'id, store_id, sale_id, shift_id, customer_id, created_at, [store_id+created_at], [store_id+sale_id]',
      stock_movements: 'id, store_id, product_id, type, created_at, [store_id+product_id]',
      customers: 'id, store_id, phone, name, [store_id+name]',
      customer_ledger: 'id, store_id, customer_id, created_at, [store_id+customer_id+created_at]',
      suppliers: 'id, store_id, name, phone, [store_id+name]',
      purchase_invoices:
        'id, store_id, supplier_id, invoice_number, created_at, [store_id+created_at], [store_id+supplier_id+created_at]',
      supplier_ledger:
        'id, store_id, supplier_id, purchase_invoice_id, created_at, [store_id+supplier_id+created_at]',
    });

    // الإصدار 6: فهارس إضافية للورديات وحركات المخزون والتصنيفات لدعم Pagination الكامل
    this.version(6).stores({
      products:
        'id, store_id, barcode, name, category, [store_id+name], [store_id+category+name], [store_id+updated_at]',
      stock_movements:
        'id, store_id, product_id, type, created_at, [store_id+product_id], [store_id+created_at]',
      shifts: 'id, store_id, status, opened_at, [store_id+opened_at]',
      shift_expenses: 'id, store_id, shift_id, created_at, [store_id+shift_id]',
    });
  }
}

export const db = new UnifiedPosDB();

export async function seedInitialArabicData(storeId = DEFAULT_STORE_ID): Promise<void> {
  const count = await db.products.where('store_id').equals(storeId).count();
  if (count > 0) return;

  const now = new Date().toISOString();
  const sampleProducts: Product[] = [
    {
      id: '20000000-0000-0000-0000-000000000001',
      store_id: storeId,
      name: 'حليب جهينة كامل الدسم 1 لتر',
      category: 'ألبان',
      barcode: '6221001',
      cost_piasters: 3800,
      price_piasters: 4500,
      min_stock: 10,
      is_active: true,
      updated_at: now,
    },
    {
      id: '20000000-0000-0000-0000-000000000002',
      store_id: storeId,
      name: 'أرز الضحى مصري فاخر 1 كجم',
      category: 'بقوليات',
      barcode: '6221002',
      cost_piasters: 2900,
      price_piasters: 3500,
      min_stock: 15,
      is_active: true,
      updated_at: now,
    },
    {
      id: '20000000-0000-0000-0000-000000000003',
      store_id: storeId,
      name: 'زيت عباد الشمس عافية 800 مل',
      category: 'زيوت',
      barcode: '6221003',
      cost_piasters: 5800,
      price_piasters: 6800,
      min_stock: 8,
      is_active: true,
      updated_at: now,
    },
    {
      id: '20000000-0000-0000-0000-000000000004',
      store_id: storeId,
      name: 'جبنة عبور لاند فيتا 500 جم',
      category: 'ألبان',
      barcode: '6221004',
      cost_piasters: 3200,
      price_piasters: 3900,
      min_stock: 12,
      is_active: true,
      updated_at: now,
    },
  ];

  const initialMovements: StockMovement[] = sampleProducts.map((p, idx) => ({
    id: `30000000-0000-0000-0000-00000000000${idx + 1}`,
    store_id: storeId,
    product_id: p.id,
    type: 'purchase',
    qty_delta: 35,
    note: 'رصيد افتتاحي',
    created_at: now,
  }));

  await db.transaction('rw', [db.products, db.stock_movements], async () => {
    await db.products.bulkPut(sampleProducts);
    await db.stock_movements.bulkPut(initialMovements);
  });
}
