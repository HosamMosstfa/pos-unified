export type UserRole = 'owner' | 'manager' | 'cashier';

export type CurrencyCode = 'EGP' | 'SAR';

export interface StoreMembership {
  store_id: string;
  store_name: string;
  role: UserRole;
  parent_store_id?: string | null;
}

export type SubItemDeductMode = 'per_unit' | 'per_line';

export interface ProductSubItem {
  sub_product_id: string;
  qty_per_unit: number;
  deduct_mode: SubItemDeductMode;
  restore_on_return?: boolean;
}

export interface Product {
  id: string;
  store_id: string;
  name: string;
  category: string;
  barcode: string;
  cost_piasters: number;
  price_piasters: number;
  wholesale_price_piasters?: number;
  wholesale_min_qty?: number;
  unit_name?: string;
  pack_name?: string;
  pack_barcode?: string;
  pack_size?: number;
  pack_price_piasters?: number;
  expiry_date?: string;
  nearest_expiry_date?: string;
  min_stock: number;
  is_active: boolean;
  vat_percent?: number | null;
  sub_items?: ProductSubItem[];
  updated_at: string;
}

export interface CartItem {
  product: Product;
  qty: number;
  isWholesaleApplied?: boolean;
  unitLabel?: string;
}

export interface Sale {
  id: string;
  store_id: string;
  shift_id: string | null;
  customer_id: string | null;
  invoice_no?: string;
  payment_method: 'cash' | 'card' | 'credit' | 'split';
  subtotal_piasters: number;
  discount_piasters: number;
  vat_piasters?: number;
  total_piasters: number;
  client_created_at: string;
  sync_status: 'synced' | 'pending' | 'failed';
}

export interface SaleItem {
  id: string;
  store_id: string;
  sale_id: string;
  product_id: string;
  product_name: string;
  qty: number;
  price_piasters: number;
  cost_piasters: number;
  vat_percent?: number;
  vat_piasters?: number;
}

export interface SaleReturnItem {
  product_id: string;
  product_name: string;
  qty: number;
  price_piasters: number;
  cost_piasters: number;
  condition?: 'resellable' | 'damaged';
}

export interface SaleReturn {
  id: string;
  store_id: string;
  sale_id: string;
  shift_id: string | null;
  customer_id: string | null;
  refund_method: 'cash' | 'credit_note' | 'exchange';
  return_total_piasters: number;
  vat_piasters?: number;
  exchange_sale_id?: string | null;
  net_difference_piasters: number;
  items: SaleReturnItem[];
  note: string;
  created_at: string;
}

export interface Payment {
  id: string;
  store_id: string;
  sale_id: string | null;
  customer_id: string | null;
  amount_piasters: number;
  method: 'cash' | 'card' | 'credit';
  created_at: string;
}

export interface StockMovement {
  id: string;
  store_id: string;
  product_id: string;
  type: 'sale' | 'purchase' | 'adjustment';
  qty_delta: number;
  note: string;
  created_at: string;
}

export interface Customer {
  id: string;
  store_id: string;
  name: string;
  phone: string;
  credit_limit_piasters: number;
  notes?: string;
  created_at: string;
}

export interface CustomerLedgerEntry {
  id: string;
  store_id: string;
  customer_id: string;
  type: 'debit' | 'credit';
  amount_piasters: number;
  note: string;
  created_at: string;
}

export interface Supplier {
  id: string;
  store_id: string;
  name: string;
  phone: string;
  company_name?: string;
  notes?: string;
  created_at: string;
}

export interface PurchaseInvoiceItem {
  product_id: string;
  product_name: string;
  qty: number;
  unit_cost_piasters: number;
}

export interface PurchaseInvoice {
  id: string;
  store_id: string;
  supplier_id: string;
  invoice_number: string;
  payment_method: 'cash' | 'credit';
  total_piasters: number;
  paid_piasters: number;
  items: PurchaseInvoiceItem[];
  note: string;
  created_at: string;
}

export interface SupplierLedgerEntry {
  id: string;
  store_id: string;
  supplier_id: string;
  purchase_invoice_id?: string | null;
  type: 'debit' | 'credit';
  amount_piasters: number;
  payment_source?: 'drawer' | 'external';
  note: string;
  created_at: string;
}

export interface Shift {
  id: string;
  store_id: string;
  opened_by_name: string;
  status: 'open' | 'closed';
  opening_cash_piasters: number;
  expected_cash_piasters?: number | null;
  actual_cash_piasters: number | null;
  closing_notes?: string;
  opened_at: string;
  closed_at: string | null;
}

export interface ShiftExpense {
  id: string;
  store_id: string;
  shift_id: string;
  amount_piasters: number;
  category: string;
  note: string;
  created_at: string;
}

export type AuditAction =
  | 'role_switch'
  | 'sale_discount'
  | 'sale_return'
  | 'cart_item_void'
  | 'stock_adjustment'
  | 'price_change'
  | 'shift_close'
  | 'shift_blind_close'
  | 'settings_change'
  | 'backup_restore';

export interface AuditLog {
  id: string;
  store_id: string;
  actor_role: UserRole;
  actor_name: string;
  action: AuditAction;
  entity_id?: string;
  details: string;
  created_at: string;
}

export interface HeldCart {
  id: string;
  store_id: string;
  label: string;
  items: CartItem[];
  discount_input: string;
  customer_id: string;
  created_at: string;
}

export interface StoreSettings {
  customStoreName: string;
  storePhone: string;
  storeAddress: string;
  receiptFooter: string;
  currencyCode: CurrencyCode;
  currencyLabel: string;
  defaultCreditLimit: number;
  enableScannerBeep: boolean;
  touchLargeMode: boolean;
  showQuickProducts: boolean;
  allowCashierShiftSummary: boolean;
  managerPinHash: string;
  requireShiftBeforeSale: boolean;
  scaleBarcodePrefix: string;
  taxNumber: string;
  vatPercent: number;
  vatIncludedInPrice: boolean;
  blindShiftClose: boolean;
  enableWholesaleAutoPrice: boolean;
  themeMode: 'light' | 'dark';
}

export type OutboxTable =
  | 'products'
  | 'sales'
  | 'sale_items'
  | 'sale_returns'
  | 'payments'
  | 'stock_movements'
  | 'customers'
  | 'customer_ledger'
  | 'suppliers'
  | 'purchase_invoices'
  | 'supplier_ledger'
  | 'shifts'
  | 'shift_expenses'
  | 'audit_logs';

export interface OutboxItem {
  id: string;
  table: OutboxTable;
  record_id: string;
  payload: Record<string, unknown>;
  created_at: string;
  retries: number;
  last_error?: string;
}
