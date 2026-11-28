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
  AuditLog,
  HeldCart,
  OutboxItem,
} from '../../core/types';

export const DEFAULT_STORE_ID = '00000000-0000-0000-0000-000000000001';

export async function seedInitialArabicData(storeId: string): Promise<void> {
  void storeId;
}

export interface CounterRecord {
  id: string;
  value: number;
}

export class UnifiedPosDatabase extends Dexie {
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
  audit_logs!: Table<AuditLog, string>;
  held_carts!: Table<HeldCart, string>;
  outbox!: Table<OutboxItem, string>;
  counters!: Table<CounterRecord, string>;

  constructor() {
    super('UnifiedPosDB');

    this.version(1).stores({
      products: 'id, store_id, barcode, pack_barcode, [store_id+name], [store_id+category+name]',
      sales:
        'id, store_id, shift_id, customer_id, invoice_no, sync_status, [store_id+client_created_at]',
      sale_items: 'id, store_id, sale_id, product_id, [store_id+sale_id]',
      sale_returns: 'id, store_id, sale_id, shift_id, [store_id+sale_id], [store_id+created_at]',
      payments: 'id, store_id, sale_id, customer_id',
      stock_movements: 'id, store_id, product_id, [store_id+product_id], [store_id+created_at]',
      customers: 'id, store_id, [store_id+name]',
      customer_ledger: 'id, store_id, customer_id, [store_id+customer_id+created_at]',
      suppliers: 'id, store_id, [store_id+name]',
      purchase_invoices: 'id, store_id, supplier_id, [store_id+created_at]',
      supplier_ledger: 'id, store_id, supplier_id, [store_id+supplier_id+created_at]',
      shifts: 'id, store_id, status, [store_id+status], [store_id+opened_at]',
      shift_expenses: 'id, store_id, shift_id, [store_id+shift_id]',
      audit_logs: 'id, store_id, [store_id+created_at]',
      held_carts: 'id, store_id, [store_id+created_at]',
      outbox: 'id, table, record_id, created_at',
      counters: 'id',
    });
  }
}

export const db = new UnifiedPosDatabase();
