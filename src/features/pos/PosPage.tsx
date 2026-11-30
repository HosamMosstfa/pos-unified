import { useState, useMemo, useRef, useCallback, useEffect, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Search,
  Barcode,
  Plus,
  Minus,
  Trash2,
  Banknote,
  CreditCard,
  UserCheck,
  Split,
  Printer,
  CheckCircle2,
  AlertCircle,
  ShoppingBag,
  Percent,
  PauseCircle,
  PlayCircle,
  KeyRound,
  Layers,
  LayoutGrid,
  X,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import {
  getStockMapForProductIds,
  getSingleProductStock,
  getCustomerDebt,
} from '../../infrastructure/db/aggregators';
import { useBarcodeScanner } from '../../infrastructure/hardware/useBarcodeScanner';
import { Receipt80mm } from '../../infrastructure/print/Receipt80mm';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import {
  checkManagerPin,
  describePinFailure,
  isPinConfigured,
  recordAuditLog,
} from '../../core/security';
import { computeCartTax, reserveInvoiceNumber } from '../../core/invoicing';
import {
  getEffectiveAvailableStock,
  expandCartSubItemMovements,
  getSubItemCostPiasters,
  normalizeSubItems,
} from '../../core/subItemsEngine';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type {
  Product,
  CartItem,
  Sale,
  SaleItem,
  StockMovement,
  Payment,
  CustomerLedgerEntry,
  Customer,
  HeldCart,
  CurrencyCode,
} from '../../core/types';
import { formatMoney, getCurrencyStep, snapPiasters, toPiasters } from '../../core/money';

interface PosPageProps {
  offlineSimulated: boolean;
}

function getPackUnitPrice(product: Product, currency: CurrencyCode): number | undefined {
  return product.pack_size && product.pack_size > 0 && product.pack_price_piasters
    ? snapPiasters(product.pack_price_piasters / product.pack_size, currency)
    : undefined;
}

async function resolveProductStockWithSubItems(storeId: string, product: Product): Promise<number> {
  const subs = normalizeSubItems(product.sub_items);
  if (subs.length === 0) {
    return getSingleProductStock(storeId, product.id);
  }

  const allProducts = await db.products.where('store_id').equals(storeId).toArray();
  const productsById = new Map<string, Product>(allProducts.map((p) => [p.id, p]));
  productsById.set(product.id, product);

  const idsToLoad = new Set<string>([product.id]);
  const stack = [...subs.map((s) => s.sub_product_id)];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (idsToLoad.has(id)) continue;
    idsToLoad.add(id);
    const child = productsById.get(id);
    for (const childSub of normalizeSubItems(child?.sub_items)) {
      if (!idsToLoad.has(childSub.sub_product_id)) {
        stack.push(childSub.sub_product_id);
      }
    }
  }

  const stockMap = await getStockMapForProductIds(storeId, Array.from(idsToLoad));
  return getEffectiveAvailableStock(product, stockMap, productsById);
}

export function PosPage({ offlineSimulated }: PosPageProps) {
  const { storeId, storeName, role, userName } = useAuth();
  const { settings, playBeep } = useSettings();

  const moneyStep = getCurrencyStep(settings.currencyCode);
  const quickCashNotes = settings.currencyCode === 'SAR' ? [10, 50, 100, 500] : [50, 100, 200];

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const [barcodeQuery, setBarcodeQuery] = useState('');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [mobilePane, setMobilePane] = useState<'catalog' | 'cart'>('catalog');

  const [cart, setCart] = useState<CartItem[]>([]);
  const cartRef = useRef<CartItem[]>([]);
  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);
  const [discountInput, setDiscountInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'credit' | 'split'>('cash');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [tenderedInput, setTenderedInput] = useState('');

  const [splitCashInput, setSplitCashInput] = useState('');
  const [splitCardInput, setSplitCardInput] = useState('');
  const [splitCreditInput, setSplitCreditInput] = useState('');

  const [heldModalOpen, setHeldModalOpen] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pendingPrintAfterPin, setPendingPrintAfterPin] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [lastPrintedReceipt, setLastPrintedReceipt] = useState<{
    sale: Sale;
    items: SaleItem[];
    customerName?: string;
    tenderedPiasters?: number;
    changePiasters?: number;
  } | null>(null);

  const categories = useLiveQuery(
    async () => {
      const set = new Set<string>();
      await db.products
        .where('store_id')
        .equals(storeId)
        .each((p) => {
          if (p.is_active !== false && p.category) set.add(p.category);
        });
      return Array.from(set);
    },
    [storeId],
    [] as string[],
  );

  const heldCarts = useLiveQuery(
    () =>
      db.held_carts
        .where('[store_id+created_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .toArray(),
    [storeId],
    [] as HeldCart[],
  );

  const paginatedCatalog = usePaginatedDexie<Product>({
    pageSize: 24,
    searchQuery: catalogSearch,
    deps: [storeId, selectedCategory],
    countTotal: () => {
      if (selectedCategory === 'ALL') {
        return db.products
          .where('store_id')
          .equals(storeId)
          .filter((p) => p.is_active !== false)
          .count();
      }
      return db.products
        .where('[store_id+category+name]')
        .between(
          [storeId, selectedCategory, Dexie.minKey],
          [storeId, selectedCategory, Dexie.maxKey],
        )
        .filter((p) => p.is_active !== false)
        .count();
    },
    queryPage: (offset, limit) => {
      if (selectedCategory === 'ALL') {
        return db.products
          .where('[store_id+name]')
          .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
          .filter((p) => p.is_active !== false)
          .offset(offset)
          .limit(limit)
          .toArray();
      }
      return db.products
        .where('[store_id+category+name]')
        .between(
          [storeId, selectedCategory, Dexie.minKey],
          [storeId, selectedCategory, Dexie.maxKey],
        )
        .filter((p) => p.is_active !== false)
        .offset(offset)
        .limit(limit)
        .toArray();
    },
    searchItems: (q) => {
      const lower = q.toLowerCase();
      return db.products
        .where('store_id')
        .equals(storeId)
        .filter(
          (p) =>
            p.is_active !== false &&
            (selectedCategory === 'ALL' || p.category === selectedCategory) &&
            (p.name.toLowerCase().includes(lower) ||
              p.barcode.includes(lower) ||
              (p.pack_barcode ?? '').includes(lower)),
        )
        .limit(120)
        .toArray();
    },
  });

  const visibleStockMap = useLiveQuery(
    async () => {
      const items = paginatedCatalog.items;
      if (items.length === 0) return {} as Record<string, number>;

      const hasAnySubItems = items.some((p) => normalizeSubItems(p.sub_items).length > 0);
      if (!hasAnySubItems) {
        return getStockMapForProductIds(
          storeId,
          items.map((p) => p.id),
        );
      }

      const allProducts = await db.products.where('store_id').equals(storeId).toArray();
      const productsById = new Map<string, Product>(allProducts.map((p) => [p.id, p]));
      const neededIds = new Set<string>();

      const collectIds = (product: Product, visited: Set<string>) => {
        if (visited.has(product.id)) return;
        visited.add(product.id);
        neededIds.add(product.id);
        for (const sub of normalizeSubItems(product.sub_items)) {
          neededIds.add(sub.sub_product_id);
          const child = productsById.get(sub.sub_product_id);
          if (child) collectIds(child, visited);
        }
      };

      for (const item of items) {
        collectIds(item, new Set<string>());
      }

      const rawMap = await getStockMapForProductIds(storeId, Array.from(neededIds));
      const effectiveMap: Record<string, number> = { ...rawMap };
      for (const item of items) {
        if (normalizeSubItems(item.sub_items).length > 0) {
          effectiveMap[item.id] = getEffectiveAvailableStock(item, rawMap, productsById);
        }
      }
      return effectiveMap;
    },
    [storeId, paginatedCatalog.items],
    {} as Record<string, number>,
  );

  const customersList = useLiveQuery(
    () =>
      paymentMethod === 'credit' || paymentMethod === 'split'
        ? db.customers
            .where('[store_id+name]')
            .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
            .toArray()
        : Promise.resolve([] as Customer[]),
    [storeId, paymentMethod],
    [],
  );

  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  const shiftRequired = settings.requireShiftBeforeSale || role === 'cashier';

  const resolveLinePricing = useCallback(
    (
      baseProduct: Product,
      nextQty: number,
      packOverridePrice?: number,
    ): { effectivePrice: number; isWholesaleApplied: boolean } => {
      if (typeof packOverridePrice === 'number' && packOverridePrice > 0) {
        return { effectivePrice: packOverridePrice, isWholesaleApplied: true };
      }
      if (
        settings.enableWholesaleAutoPrice &&
        baseProduct.wholesale_price_piasters &&
        baseProduct.wholesale_price_piasters > 0 &&
        baseProduct.wholesale_min_qty &&
        nextQty >= baseProduct.wholesale_min_qty
      ) {
        return { effectivePrice: baseProduct.wholesale_price_piasters, isWholesaleApplied: true };
      }
      return { effectivePrice: baseProduct.price_piasters, isWholesaleApplied: false };
    },
    [settings.enableWholesaleAutoPrice],
  );

  const addToCart = useCallback(
    (product: Product, qtyToAdd = 1, packOverridePrice?: number, unitLabel?: string) => {
      playBeep();
      setCart((prev) => {
        const existing = prev.find((i) => i.product.id === product.id);
        const nextQty = Number(((existing?.qty ?? 0) + qtyToAdd).toFixed(3));
        const effectiveOverride =
          packOverridePrice ??
          (existing?.unitLabel ? getPackUnitPrice(product, settings.currencyCode) : undefined);
        const { effectivePrice, isWholesaleApplied } = resolveLinePricing(
          product,
          nextQty,
          effectiveOverride,
        );
        const pricedProduct: Product = { ...product, price_piasters: effectivePrice };

        if (existing) {
          return prev.map((i) =>
            i.product.id === product.id
              ? {
                  product: pricedProduct,
                  qty: nextQty,
                  isWholesaleApplied,
                  unitLabel: unitLabel ?? i.unitLabel,
                }
              : i,
          );
        }
        return [...prev, { product: pricedProduct, qty: nextQty, isWholesaleApplied, unitLabel }];
      });
    },
    [playBeep, resolveLinePricing, settings.currencyCode],
  );

  const tryAddProduct = useCallback(
    async (product: Product, qty: number, packOverridePrice?: number, unitLabel?: string) => {
      const todayIso = new Date().toLocaleDateString('en-CA');
      const productExpiry = product.nearest_expiry_date ?? product.expiry_date;
      if (productExpiry && productExpiry < todayIso) {
        setFeedback({
          type: 'error',
          text: `ممنوع البيع: الصنف (${product.name}) منتهي الصلاحية (${productExpiry})`,
        });
        return;
      }

      const stock = await resolveProductStockWithSubItems(storeId, product);
      const inCart = cartRef.current.find((i) => i.product.id === product.id)?.qty ?? 0;
      if (stock < inCart + qty) {
        setFeedback({
          type: 'error',
          text: `تنبيه: رصيد (${product.name}) ${stock} فقط، والمطلوب ${Number((inCart + qty).toFixed(3))}`,
        });
      } else {
        setFeedback(null);
      }

      addToCart(product, qty, packOverridePrice, unitLabel);
    },
    [storeId, addToCart],
  );

  const processScannedCode = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;

      let lookupBarcode = code;
      let parsedQty = 1;

      const prefix = settings.scaleBarcodePrefix.trim();
      if (prefix && code.length === 13 && code.startsWith(prefix) && /^\d+$/.test(code)) {
        const itemPlu = code.slice(2, 7);
        const weightGrams = parseInt(code.slice(7, 12), 10);
        if (weightGrams > 0) {
          lookupBarcode = itemPlu;
          parsedQty = Number((weightGrams / 1000).toFixed(3));
        }
      }

      let product = await db.products
        .where('barcode')
        .equals(lookupBarcode)
        .filter((p) => p.store_id === storeId && p.is_active !== false)
        .first();

      let packOverridePrice: number | undefined;
      let scannedUnitLabel: string | undefined;

      if (!product) {
        const packProduct = await db.products
          .where('pack_barcode')
          .equals(lookupBarcode)
          .filter((p) => p.store_id === storeId && p.is_active !== false)
          .first();

        if (packProduct && packProduct.pack_size && packProduct.pack_size > 0) {
          product = packProduct;
          parsedQty = packProduct.pack_size;
          scannedUnitLabel = packProduct.pack_name ?? 'كرتونة';
          if (packProduct.pack_price_piasters && packProduct.pack_price_piasters > 0) {
            packOverridePrice = getPackUnitPrice(packProduct, settings.currencyCode);
          }
        }
      }

      if (!product) {
        setFeedback({ type: 'error', text: `لا يوجد صنف مسجل بالباركود: ${lookupBarcode}` });
        setBarcodeQuery('');
        return;
      }

      await tryAddProduct(product, parsedQty, packOverridePrice, scannedUnitLabel);
      setBarcodeQuery('');
      barcodeInputRef.current?.focus();
    },
    [settings.scaleBarcodePrefix, settings.currencyCode, storeId, tryAddProduct],
  );

  useBarcodeScanner((code) => {
    void processScannedCode(code);
  }, true);

  const handleBarcodeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await processScannedCode(barcodeQuery);
  };

  const updateCartQty = async (productId: string, delta: number) => {
    const targetItem = cart.find((item) => item.product.id === productId);
    if (!targetItem) return;

    const nextQty = Number((targetItem.qty + delta).toFixed(3));
    if (nextQty <= 0) {
      if (role === 'cashier') {
        await recordAuditLog({
          storeId,
          actorRole: role,
          actorName: userName,
          action: 'cart_item_void',
          entityId: productId,
          details: `حذف الصنف (${targetItem.product.name}) كمية (${targetItem.qty}) من السلة قبل الحفظ`,
        });
      }
      setCart((prev) => prev.filter((item) => item.product.id !== productId));
      return;
    }

    const originalProduct = (await db.products.get(productId)) ?? targetItem.product;
    const { effectivePrice, isWholesaleApplied } = resolveLinePricing(
      originalProduct,
      nextQty,
      targetItem.unitLabel ? getPackUnitPrice(originalProduct, settings.currencyCode) : undefined,
    );
    if (delta > 0) {
      const stock = await resolveProductStockWithSubItems(storeId, originalProduct);
      if (stock < nextQty) {
        setFeedback({
          type: 'error',
          text: `تنبيه: رصيد (${originalProduct.name}) ${stock} فقط، والمطلوب ${nextQty}`,
        });
      }
    }

    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId
          ? {
              ...item,
              product: { ...originalProduct, price_piasters: effectivePrice },
              qty: nextQty,
              isWholesaleApplied,
            }
          : item,
      ),
    );
  };

  const subtotalPiasters = useMemo(
    () =>
      cart.reduce(
        (sum, item) =>
          sum + snapPiasters(item.product.price_piasters * item.qty, settings.currencyCode),
        0,
      ),
    [cart, settings.currencyCode],
  );

  const discountPiasters = useMemo(() => {
    const raw = Math.max(0, toPiasters(discountInput || 0, settings.currencyCode));
    return Math.min(subtotalPiasters, raw);
  }, [discountInput, subtotalPiasters, settings.currencyCode]);

  const cartTax = useMemo(
    () =>
      computeCartTax(
        cart.map((item) => ({
          id: item.product.id,
          pricePiasters: item.product.price_piasters,
          qty: item.qty,
          vatPercent: item.product.vat_percent,
        })),
        discountPiasters,
        settings.vatPercent,
        settings.vatIncludedInPrice,
      ),
    [cart, discountPiasters, settings.vatPercent, settings.vatIncludedInPrice],
  );

  const vatBreakdown = useMemo(() => {
    const snappedVat = snapPiasters(cartTax.vatPiasters, settings.currencyCode);
    const netAfterDiscount = Math.max(0, subtotalPiasters - discountPiasters);
    const grandTotal = settings.vatIncludedInPrice
      ? netAfterDiscount
      : netAfterDiscount + snappedVat;
    return {
      vatPiasters: snappedVat,
      grandTotalPiasters: grandTotal,
    };
  }, [
    cartTax.vatPiasters,
    subtotalPiasters,
    discountPiasters,
    settings.vatIncludedInPrice,
    settings.currencyCode,
  ]);

  const totalPiasters = vatBreakdown.grandTotalPiasters;

  const tenderedPiasters = useMemo(
    () => Math.max(0, toPiasters(tenderedInput || 0, settings.currencyCode)),
    [tenderedInput, settings.currencyCode],
  );

  const changePiasters = useMemo(() => {
    if (paymentMethod !== 'cash' || tenderedPiasters <= totalPiasters) return 0;
    return tenderedPiasters - totalPiasters;
  }, [paymentMethod, tenderedPiasters, totalPiasters]);

  const splitBreakdown = useMemo(() => {
    const cash = Math.max(0, toPiasters(splitCashInput || 0, settings.currencyCode));
    const card = Math.max(0, toPiasters(splitCardInput || 0, settings.currencyCode));
    const credit = Math.max(0, toPiasters(splitCreditInput || 0, settings.currencyCode));
    return { cash, card, credit, sum: cash + card + credit };
  }, [splitCashInput, splitCardInput, splitCreditInput, settings.currencyCode]);

  const handleHoldCurrentCart = useCallback(async () => {
    if (cart.length === 0) return;
    const held: HeldCart = {
      id: crypto.randomUUID(),
      store_id: storeId,
      label: `فاتورة معلقة (${cart.length} أصناف) — ${formatMoney(totalPiasters, settings.currencyCode)} ${settings.currencyLabel}`,
      items: cart,
      discount_input: discountInput,
      customer_id: selectedCustomerId,
      created_at: new Date().toISOString(),
    };
    await db.held_carts.put(held);
    setCart([]);
    setDiscountInput('');
    setSelectedCustomerId('');
    setTenderedInput('');
    setMobilePane('catalog');
    setFeedback({ type: 'success', text: 'تم تعليق الفاتورة بنجاح — يمكنك استرجاعها في أي وقت' });
  }, [
    cart,
    storeId,
    totalPiasters,
    settings.currencyCode,
    settings.currencyLabel,
    discountInput,
    selectedCustomerId,
  ]);

  const handleResumeHeldCart = async (held: HeldCart) => {
    setCart(held.items);
    setDiscountInput(held.discount_input);
    setSelectedCustomerId(held.customer_id);
    await db.held_carts.delete(held.id);
    setHeldModalOpen(false);
    setMobilePane('cart');
    setFeedback({ type: 'success', text: 'تم استرجاع الفاتورة المعلقة إلى السلة' });
  };

  const executeCheckout = useCallback(
    async (shouldPrint: boolean, managerApproved = false) => {
      if (cart.length === 0) return;

      if (shiftRequired && !openShift) {
        setFeedback({
          type: 'error',
          text: 'يجب فتح وردية كاشير أولاً من تبويب (الورديات والتقارير) قبل البيع',
        });
        return;
      }

      const discountPercent =
        subtotalPiasters > 0 ? (discountPiasters / subtotalPiasters) * 100 : 0;
      if (role === 'cashier' && discountPercent > 15 && !managerApproved) {
        if (!isPinConfigured(settings.managerPinHash)) {
          setFeedback({
            type: 'error',
            text: 'الخصم أكثر من 15% يحتاج موافقة المدير، ولم يتم ضبط PIN بعد. المالك يضبطه من الإعدادات.',
          });
          return;
        }
        setPendingPrintAfterPin(shouldPrint);
        setPinInput('');
        setPinModalOpen(true);
        return;
      }

      const creditRequired =
        paymentMethod === 'credit'
          ? totalPiasters
          : paymentMethod === 'split'
            ? splitBreakdown.credit
            : 0;

      if (paymentMethod === 'split' && splitBreakdown.sum !== totalPiasters) {
        setFeedback({
          type: 'error',
          text: `مجموع الدفع المختلط (${formatMoney(splitBreakdown.sum, settings.currencyCode)}) لا يساوي صافي الفاتورة (${formatMoney(totalPiasters, settings.currencyCode)})`,
        });
        return;
      }

      if (
        paymentMethod === 'cash' &&
        tenderedInput.trim() !== '' &&
        tenderedPiasters < totalPiasters
      ) {
        setFeedback({
          type: 'error',
          text: `المبلغ المدفوع (${formatMoney(tenderedPiasters, settings.currencyCode)}) أقل من الإجمالي (${formatMoney(totalPiasters, settings.currencyCode)})`,
        });
        return;
      }

      const allStoreProducts = await db.products.where('store_id').equals(storeId).toArray();
      const productsById = new Map<string, Product>(allStoreProducts.map((p) => [p.id, p]));
      for (const item of cart) {
        if (!productsById.has(item.product.id)) {
          productsById.set(item.product.id, item.product);
        }
      }

      const requiredByProduct = new Map<string, { name: string; qty: number }>();
      for (const item of cart) {
        const prev = requiredByProduct.get(item.product.id);
        requiredByProduct.set(item.product.id, {
          name: item.product.name,
          qty: Number(((prev?.qty ?? 0) + item.qty).toFixed(3)),
        });
      }

      const stockIdsToCheck = new Set<string>(requiredByProduct.keys());
      for (const item of cart) {
        for (const sub of normalizeSubItems(item.product.sub_items)) {
          stockIdsToCheck.add(sub.sub_product_id);
        }
      }
      const checkoutStockMap = await getStockMapForProductIds(storeId, Array.from(stockIdsToCheck));

      const shortages: string[] = [];
      for (const [productId, need] of requiredByProduct) {
        const prod = productsById.get(productId);
        const available = prod
          ? getEffectiveAvailableStock(prod, checkoutStockMap, productsById)
          : (checkoutStockMap[productId] ?? 0);
        if (available < need.qty) {
          shortages.push(`${need.name} (متاح ${available}، مطلوب ${need.qty})`);
        }
      }

      if (shortages.length > 0) {
        const text = `الرصيد لا يكفي: ${shortages.join('، ')}`;
        if (role === 'cashier') {
          setFeedback({ type: 'error', text });
          return;
        }
        if (!window.confirm(`${text}\nتأكيد البيع بالسالب؟`)) return;
      }

      let customer: Customer | undefined;
      if (creditRequired > 0) {
        if (!selectedCustomerId) {
          setFeedback({ type: 'error', text: 'اختر العميل لتسجيل الجزء الآجل على حسابه' });
          return;
        }
        customer = await db.customers.get(selectedCustomerId);
        if (!customer) {
          setFeedback({ type: 'error', text: 'بيانات العميل غير موجودة' });
          return;
        }
        const currentDebt = await getCustomerDebt(storeId, customer.id);
        if (currentDebt + creditRequired > customer.credit_limit_piasters) {
          setFeedback({
            type: 'error',
            text: `المبلغ الآجل يتجاوز سقف ائتمان العميل (${formatMoney(customer.credit_limit_piasters, settings.currencyCode)} ${settings.currencyLabel})`,
          });
          return;
        }
      }

      const now = new Date().toISOString();
      const saleId = crypto.randomUUID();
      const saleRef = `#${saleId.slice(0, 6)}`;

      const saleRecord: Sale = {
        id: saleId,
        store_id: storeId,
        shift_id: openShift?.id ?? null,
        customer_id: creditRequired > 0 ? selectedCustomerId : null,
        payment_method: paymentMethod,
        subtotal_piasters: subtotalPiasters,
        discount_piasters: discountPiasters,
        vat_piasters: vatBreakdown.vatPiasters,
        total_piasters: totalPiasters,
        client_created_at: now,
        sync_status: 'pending',
      };

      const saleItemsRecords: SaleItem[] = cart.map((item, idx) => ({
        id: crypto.randomUUID(),
        store_id: storeId,
        sale_id: saleId,
        product_id: item.product.id,
        product_name: item.product.name,
        qty: item.qty,
        price_piasters: item.product.price_piasters,
        cost_piasters:
          item.product.cost_piasters > 0
            ? item.product.cost_piasters
            : getSubItemCostPiasters(item.product, productsById),
        vat_percent: cartTax.lines[idx]?.vatPercent ?? 0,
        vat_piasters: snapPiasters(cartTax.lines[idx]?.vatPiasters ?? 0, settings.currencyCode),
      }));

      const directMovements: StockMovement[] = cart
        .filter((item) => normalizeSubItems(item.product.sub_items).length === 0)
        .map((item) => ({
          id: crypto.randomUUID(),
          store_id: storeId,
          product_id: item.product.id,
          type: 'sale',
          qty_delta: -item.qty,
          note: `فاتورة بيع ${saleRef}`,
          created_at: now,
        }));

      const subItemMovements = expandCartSubItemMovements({
        storeId,
        cartItems: cart,
        productsById,
        saleRef,
        createdAt: now,
      });

      const movements: StockMovement[] = [...directMovements, ...subItemMovements];

      const paymentRecords: Payment[] = [];
      if (paymentMethod === 'cash' || paymentMethod === 'card' || paymentMethod === 'credit') {
        paymentRecords.push({
          id: crypto.randomUUID(),
          store_id: storeId,
          sale_id: saleId,
          customer_id: paymentMethod === 'credit' ? selectedCustomerId : null,
          amount_piasters: totalPiasters,
          method: paymentMethod,
          created_at: now,
        });
      } else {
        if (splitBreakdown.cash > 0) {
          paymentRecords.push({
            id: crypto.randomUUID(),
            store_id: storeId,
            sale_id: saleId,
            customer_id: null,
            amount_piasters: splitBreakdown.cash,
            method: 'cash',
            created_at: now,
          });
        }
        if (splitBreakdown.card > 0) {
          paymentRecords.push({
            id: crypto.randomUUID(),
            store_id: storeId,
            sale_id: saleId,
            customer_id: null,
            amount_piasters: splitBreakdown.card,
            method: 'card',
            created_at: now,
          });
        }
        if (splitBreakdown.credit > 0) {
          paymentRecords.push({
            id: crypto.randomUUID(),
            store_id: storeId,
            sale_id: saleId,
            customer_id: selectedCustomerId,
            amount_piasters: splitBreakdown.credit,
            method: 'credit',
            created_at: now,
          });
        }
      }

      try {
        await db.transaction(
          'rw',
          [
            db.shifts,
            db.sales,
            db.sale_items,
            db.stock_movements,
            db.payments,
            db.customer_ledger,
            db.audit_logs,
            db.outbox,
            db.counters,
          ],
          async () => {
            const currentOpenShift = await db.shifts
              .where({ store_id: storeId, status: 'open' })
              .first();

            if (shiftRequired && !currentOpenShift) {
              throw new Error('NO_OPEN_SHIFT');
            }

            saleRecord.shift_id = currentOpenShift?.id ?? null;
            saleRecord.invoice_no = await reserveInvoiceNumber(storeId);
            await db.sales.put(saleRecord);
            await db.sale_items.bulkPut(saleItemsRecords);
            await db.stock_movements.bulkPut(movements);
            await db.payments.bulkPut(paymentRecords);

            await enqueueOutbox(
              'sales',
              saleRecord.id,
              saleRecord as unknown as Record<string, unknown>,
            );
            for (const si of saleItemsRecords) {
              await enqueueOutbox('sale_items', si.id, si as unknown as Record<string, unknown>);
            }
            for (const mv of movements) {
              await enqueueOutbox(
                'stock_movements',
                mv.id,
                mv as unknown as Record<string, unknown>,
              );
            }
            for (const pay of paymentRecords) {
              await enqueueOutbox('payments', pay.id, pay as unknown as Record<string, unknown>);
            }

            if (creditRequired > 0 && selectedCustomerId) {
              const ledgerEntry: CustomerLedgerEntry = {
                id: crypto.randomUUID(),
                store_id: storeId,
                customer_id: selectedCustomerId,
                type: 'debit',
                amount_piasters: creditRequired,
                note: `فاتورة مبيعات آجلة ${saleRef}`,
                created_at: now,
              };
              await db.customer_ledger.put(ledgerEntry);
              await enqueueOutbox(
                'customer_ledger',
                ledgerEntry.id,
                ledgerEntry as unknown as Record<string, unknown>,
              );
            }

            if (discountPiasters > 0) {
              await recordAuditLog({
                storeId,
                actorRole: role,
                actorName: userName,
                action: 'sale_discount',
                entityId: saleId,
                details: `خصم بقيمة ${formatMoney(discountPiasters, settings.currencyCode)} ${settings.currencyLabel} على الفاتورة ${saleRef}`,
              });
            }
          },
        );
      } catch (err) {
        if (err instanceof Error && err.message === 'NO_OPEN_SHIFT') {
          setFeedback({
            type: 'error',
            text: 'الوردية مغلقة — افتح وردية كاشير جديدة قبل حفظ الفاتورة',
          });
          return;
        }
        throw err;
      }

      setLastPrintedReceipt({
        sale: saleRecord,
        items: saleItemsRecords,
        customerName: customer?.name,
        tenderedPiasters: paymentMethod === 'cash' ? tenderedPiasters : undefined,
        changePiasters: paymentMethod === 'cash' ? changePiasters : undefined,
      });

      setCart([]);
      setDiscountInput('');
      setTenderedInput('');
      setSplitCashInput('');
      setSplitCardInput('');
      setSplitCreditInput('');
      setPaymentMethod('cash');
      setSelectedCustomerId('');
      setMobilePane('catalog');
      setFeedback({
        type: 'success',
        text: `تم حفظ الفاتورة ${saleRecord.invoice_no ?? `#${saleId.slice(0, 8).toUpperCase()}`} بنجاح`,
      });

      void flushOutbox(offlineSimulated);
      barcodeInputRef.current?.focus();

      if (shouldPrint) {
        setTimeout(() => window.print(), 100);
      }
    },
    [
      cart,
      shiftRequired,
      settings.currencyCode,
      settings.currencyLabel,
      openShift,
      subtotalPiasters,
      discountPiasters,
      cartTax,
      vatBreakdown.vatPiasters,
      role,
      userName,
      paymentMethod,
      totalPiasters,
      splitBreakdown,
      selectedCustomerId,
      storeId,
      tenderedPiasters,
      tenderedInput,
      changePiasters,
      offlineSimulated,
      settings.managerPinHash,
    ],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2' && cart.length > 0 && !(shiftRequired && !openShift)) {
        e.preventDefault();
        void executeCheckout(false);
      } else if (e.key === 'F4' && cart.length > 0) {
        e.preventDefault();
        void handleHoldCurrentCart();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cart.length, shiftRequired, openShift, executeCheckout, handleHoldCurrentCart]);

  const handleConfirmDiscountPin = async (e: FormEvent) => {
    e.preventDefault();
    const check = await checkManagerPin(pinInput, settings.managerPinHash);
    if (!check.ok) {
      setFeedback({ type: 'error', text: describePinFailure(check) });
      return;
    }
    setPinModalOpen(false);
    setPinInput('');
    await executeCheckout(pendingPrintAfterPin, true);
  };

  const btnPadding = settings.touchLargeMode ? 'py-3 px-3.5' : 'py-2 px-3';

  return (
    <div className="h-full w-full flex flex-col min-h-0 overflow-hidden">
      <div className="lg:hidden shrink-0 grid grid-cols-2 gap-2 mb-2.5 bg-white p-1.5 rounded-2xl border border-slate-200 shadow-sm print:hidden">
        <button
          type="button"
          onClick={() => setMobilePane('catalog')}
          className={`py-2 px-3 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition ${
            mobilePane === 'catalog'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <LayoutGrid className="w-4 h-4" />
          الأصناف والباركود
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('cart')}
          className={`py-2 px-3 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition ${
            mobilePane === 'cart'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          السلة ({cart.length})
          {totalPiasters > 0 && (
            <span className="px-1.5 py-0.5 rounded-md bg-black/20 text-[0.65rem]">
              {formatMoney(totalPiasters, settings.currencyCode)}
            </span>
          )}
        </button>
      </div>

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3.5 overflow-hidden print:hidden">
        <div
          className={`lg:col-span-7 xl:col-span-8 h-full min-h-0 flex-col bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden ${
            mobilePane === 'catalog' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="shrink-0 p-3 sm:p-4 border-b border-slate-100 space-y-2.5 bg-white">
            <form onSubmit={handleBarcodeSubmit} className="flex gap-2">
              <div className="relative flex-1">
                <Barcode className="w-4 h-4 text-emerald-600 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={barcodeInputRef}
                  data-barcode-input="true"
                  type="text"
                  autoFocus
                  value={barcodeQuery}
                  onChange={(e) => setBarcodeQuery(e.target.value)}
                  placeholder="امسح باركود القطعة، الكرتونة، أو الميزان واضغط Enter..."
                  className={`w-full pr-9 pl-3 ${
                    settings.touchLargeMode ? 'py-3 text-sm' : 'py-2 text-xs'
                  } rounded-xl border border-slate-300 font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500`}
                />
              </div>
              <button
                type="submit"
                className={`${btnPadding} rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0`}
              >
                إضافة
              </button>
            </form>

            {settings.showQuickProducts && (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative sm:w-56 shrink-0">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => {
                      setCatalogSearch(e.target.value);
                      paginatedCatalog.setPage(1);
                    }}
                    placeholder="بحث بالاسم أو الباركود..."
                    className="w-full pr-9 pl-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:bg-white focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCategory('ALL');
                      paginatedCatalog.setPage(1);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition ${
                      selectedCategory === 'ALL'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    الكل ({paginatedCatalog.totalItems})
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setSelectedCategory(cat);
                        paginatedCatalog.setPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition ${
                        selectedCategory === cat
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {settings.showQuickProducts ? (
            <>
              <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-3 sm:p-4 bg-slate-50/40">
                {paginatedCatalog.items.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-400">
                    لا توجد أصناف مطابقة للبحث
                  </div>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2.5">
                    {paginatedCatalog.items.map((product) => {
                      const stock = visibleStockMap[product.id] ?? 0;
                      const isLow = stock <= product.min_stock;
                      const subItemsCount = normalizeSubItems(product.sub_items).length;

                      return (
                        <div
                          key={product.id}
                          style={{ contentVisibility: 'auto' }}
                          className="p-2.5 sm:p-3 rounded-xl border border-slate-200 hover:border-emerald-500 hover:shadow-sm transition flex flex-col justify-between gap-2 bg-white"
                        >
                          <button
                            type="button"
                            onClick={() => void tryAddProduct(product, 1)}
                            className="text-right space-y-1 flex-1"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[0.65rem] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 truncate max-w-20">
                                {product.category}
                              </span>
                              {subItemsCount > 0 ? (
                                <span className="text-[0.6rem] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold shrink-0">
                                  مركّب ({subItemsCount})
                                </span>
                              ) : (
                                product.wholesale_min_qty && (
                                  <span className="text-[0.6rem] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-bold shrink-0">
                                    جملة {product.wholesale_min_qty}+
                                  </span>
                                )
                              )}
                            </div>
                            <p className="font-bold text-xs text-slate-800 line-clamp-2 leading-snug">
                              {product.name}
                            </p>
                          </button>

                          <div className="space-y-1.5 pt-1.5 border-t border-slate-100">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-extrabold text-xs text-emerald-700">
                                {formatMoney(product.price_piasters, settings.currencyCode)}{' '}
                                <span className="text-[0.65rem] font-normal">
                                  {settings.currencyLabel}
                                </span>
                              </span>
                              <span
                                className={`text-[0.65rem] font-bold px-1.5 py-0.5 rounded ${
                                  stock <= 0
                                    ? 'bg-rose-100 text-rose-700'
                                    : isLow
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {stock}
                              </span>
                            </div>

                            {product.pack_size && product.pack_size > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  void tryAddProduct(
                                    product,
                                    product.pack_size!,
                                    getPackUnitPrice(product, settings.currencyCode),
                                    product.pack_name ?? 'كرتونة',
                                  )
                                }
                                className="w-full py-1 px-2 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[0.65rem] font-bold flex items-center justify-center gap-1"
                              >
                                <Layers className="w-3 h-3 shrink-0" />
                                <span className="truncate">
                                  + {product.pack_name ?? 'كرتونة'} ({product.pack_size})
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="shrink-0 border-t border-slate-200 bg-white">
                <PaginationBar
                  compact
                  page={paginatedCatalog.page}
                  totalPages={paginatedCatalog.totalPages}
                  totalItems={paginatedCatalog.totalItems}
                  pageSize={paginatedCatalog.pageSize}
                  onPageChange={paginatedCatalog.setPage}
                />
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-400 p-6 text-center">
              وضع المسح السريع بالباركود مفعل (يمكنك إظهار شبكة الأصناف من الإعدادات)
            </div>
          )}
        </div>

        <div
          className={`lg:col-span-5 xl:col-span-4 h-full min-h-0 flex-col bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden ${
            mobilePane === 'cart' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="shrink-0 p-3 sm:p-4 border-b border-slate-100 space-y-2 bg-white">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-extrabold text-slate-800 flex items-center gap-2 text-sm">
                <ShoppingBag className="w-4 h-4 text-emerald-600" />
                السلة ({cart.length})
              </h2>

              <div className="flex items-center gap-1.5">
                {heldCarts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHeldModalOpen(true)}
                    className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 text-[0.7rem] font-bold flex items-center gap-1"
                  >
                    <PlayCircle className="w-3.5 h-3.5" />
                    معلقة ({heldCarts.length})
                  </button>
                )}

                {cart.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleHoldCurrentCart()}
                      title="تعليق الفاتورة (F4)"
                      className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[0.7rem] font-bold flex items-center gap-1"
                    >
                      <PauseCircle className="w-3.5 h-3.5" />
                      تعليق
                    </button>
                    <button
                      type="button"
                      onClick={() => setCart([])}
                      className="text-[0.7rem] text-rose-600 font-bold hover:underline px-1"
                    >
                      تفريغ
                    </button>
                  </>
                )}
              </div>
            </div>

            {shiftRequired && !openShift && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span className="leading-snug">
                  الوردية مغلقة — افتح وردية من (الورديات والتقارير) لتفعيل الدفع.
                </span>
              </div>
            )}

            {feedback && (
              <div
                className={`p-2.5 rounded-xl text-xs font-bold flex items-center gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border border-rose-200'
                }`}
              >
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                )}
                <span className="leading-snug">{feedback.text}</span>
              </div>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-3 sm:px-4 divide-y divide-slate-100">
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-xs text-slate-400 py-8">
                <ShoppingBag className="w-8 h-8 text-slate-200 mb-2" />
                <p>امسح الباركود أو اختر أصنافاً لبدء الفاتورة</p>
              </div>
            ) : (
              cart.map(({ product, qty, isWholesaleApplied }) => {
                const subCount = normalizeSubItems(product.sub_items).length;
                return (
                  <div key={product.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="font-bold text-xs text-slate-800 truncate">{product.name}</p>
                        {isWholesaleApplied && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[0.6rem] font-extrabold shrink-0">
                            جملة
                          </span>
                        )}
                        {subCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[0.6rem] font-extrabold shrink-0">
                            {subCount} مكونات
                          </span>
                        )}
                      </div>
                      <p className="text-[0.7rem] text-slate-400">
                        {formatMoney(product.price_piasters, settings.currencyCode)} × {qty}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void updateCartQty(product.id, -1)}
                        className={`${
                          settings.touchLargeMode ? 'w-8 h-8' : 'w-7 h-7'
                        } rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center`}
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-8 text-center font-extrabold text-xs">{qty}</span>
                      <button
                        type="button"
                        onClick={() => void updateCartQty(product.id, 1)}
                        className={`${
                          settings.touchLargeMode ? 'w-8 h-8' : 'w-7 h-7'
                        } rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 flex items-center justify-center`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-16 text-left font-extrabold text-xs text-slate-800">
                        {formatMoney(
                          snapPiasters(product.price_piasters * qty, settings.currencyCode),
                          settings.currencyCode,
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => void updateCartQty(product.id, -qty)}
                        className="text-rose-500 hover:text-rose-700 p-1"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="shrink-0 p-3 sm:p-4 border-t border-slate-200 bg-slate-50/70 space-y-2.5">
            <div className="relative">
              <Percent className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="number"
                step={moneyStep}
                min="0"
                placeholder={`خصم على الفاتورة (${settings.currencyLabel})`}
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
                className="w-full pr-8 pl-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 2xl:grid-cols-4 gap-1.5">
              <button
                type="button"
                onClick={() => setPaymentMethod('cash')}
                className={`py-2 px-1.5 rounded-xl border text-[0.7rem] font-bold flex items-center justify-center gap-1 transition ${
                  paymentMethod === 'cash'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                <Banknote className="w-3.5 h-3.5" />
                نقدي
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('card')}
                className={`py-2 px-1.5 rounded-xl border text-[0.7rem] font-bold flex items-center justify-center gap-1 transition ${
                  paymentMethod === 'card'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                بطاقة
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('credit')}
                className={`py-2 px-1.5 rounded-xl border text-[0.7rem] font-bold flex items-center justify-center gap-1 transition ${
                  paymentMethod === 'credit'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                آجل
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('split')}
                className={`py-2 px-1.5 rounded-xl border text-[0.7rem] font-bold flex items-center justify-center gap-1 transition ${
                  paymentMethod === 'split'
                    ? 'bg-slate-800 text-white border-slate-800'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                <Split className="w-3.5 h-3.5" />
                مختلط
              </button>
            </div>

            {paymentMethod === 'cash' && totalPiasters > 0 && (
              <div className="p-2 rounded-xl bg-white border border-slate-200 space-y-1.5 text-xs">
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    placeholder="المدفوع..."
                    value={tenderedInput}
                    onChange={(e) => setTenderedInput(e.target.value)}
                    className="flex-1 min-w-0 p-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold"
                  />
                  {quickCashNotes.map((note) => (
                    <button
                      key={note}
                      type="button"
                      onClick={() => setTenderedInput(String(note))}
                      className="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 border border-slate-200 font-bold text-[0.7rem] shrink-0"
                    >
                      {note}
                    </button>
                  ))}
                </div>
                {changePiasters > 0 && (
                  <div className="flex items-center justify-between text-emerald-700 font-extrabold px-1">
                    <span>الباقي للعميل:</span>
                    <span>
                      {formatMoney(changePiasters, settings.currencyCode)} {settings.currencyLabel}
                    </span>
                  </div>
                )}
              </div>
            )}

            {paymentMethod === 'split' && (
              <div className="p-2 rounded-xl bg-white border border-slate-200 grid grid-cols-3 gap-1.5 text-xs">
                <div>
                  <label className="text-[0.65rem] font-bold text-slate-500 block">نقدي</label>
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    value={splitCashInput}
                    onChange={(e) => setSplitCashInput(e.target.value)}
                    className="w-full p-1.5 rounded-lg border border-slate-300 font-bold"
                  />
                </div>
                <div>
                  <label className="text-[0.65rem] font-bold text-slate-500 block">بطاقة</label>
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    value={splitCardInput}
                    onChange={(e) => setSplitCardInput(e.target.value)}
                    className="w-full p-1.5 rounded-lg border border-slate-300 font-bold"
                  />
                </div>
                <div>
                  <label className="text-[0.65rem] font-bold text-slate-500 block">آجل</label>
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    value={splitCreditInput}
                    onChange={(e) => setSplitCreditInput(e.target.value)}
                    className="w-full p-1.5 rounded-lg border border-slate-300 font-bold"
                  />
                </div>
              </div>
            )}

            {(paymentMethod === 'credit' ||
              (paymentMethod === 'split' && splitBreakdown.credit > 0)) && (
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full p-2 rounded-xl border border-amber-300 bg-amber-50 text-xs font-bold"
              >
                <option value="">-- اختر العميل المسجل --</option>
                {customersList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.phone})
                  </option>
                ))}
              </select>
            )}

            <div className="px-3.5 py-2.5 rounded-xl bg-slate-900 text-white flex items-center justify-between">
              <div>
                <p className="text-[0.7rem] text-slate-400">الصافي المطلوب</p>
                {discountPiasters > 0 && (
                  <p className="text-[0.65rem] text-amber-300">
                    خصم: {formatMoney(discountPiasters, settings.currencyCode)}{' '}
                    {settings.currencyLabel}
                  </p>
                )}
                {vatBreakdown.vatPiasters > 0 && (
                  <p className="text-[0.65rem] text-slate-300">
                    ضريبة ({cartTax.byRate.map((r) => `${r.percent}%`).join(' + ')}):{' '}
                    {formatMoney(vatBreakdown.vatPiasters, settings.currencyCode)}
                  </p>
                )}
              </div>
              <p className="text-xl sm:text-2xl font-extrabold text-emerald-400">
                {formatMoney(totalPiasters, settings.currencyCode)}{' '}
                <span className="text-xs font-normal">{settings.currencyLabel}</span>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={cart.length === 0 || (shiftRequired && !openShift)}
                onClick={() => void executeCheckout(false)}
                className={`${
                  settings.touchLargeMode ? 'py-3.5' : 'py-2.5'
                } rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-1.5`}
              >
                <CheckCircle2 className="w-4 h-4" />
                حفظ (F2)
              </button>
              <button
                type="button"
                disabled={cart.length === 0 || (shiftRequired && !openShift)}
                onClick={() => void executeCheckout(true)}
                className={`${
                  settings.touchLargeMode ? 'py-3.5' : 'py-2.5'
                } rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-1.5`}
              >
                <Printer className="w-4 h-4" />
                حفظ وطباعة
              </button>
            </div>
          </div>
        </div>
      </div>

      {heldModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 print:hidden">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-xl space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800 text-sm">الفواتير المعلقة</h3>
              <button
                type="button"
                onClick={() => setHeldModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto custom-scrollbar text-xs">
              {heldCarts.map((h) => (
                <div key={h.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-slate-800">{h.label}</p>
                    <p className="text-[0.7rem] text-slate-400">
                      {new Date(h.created_at).toLocaleTimeString('ar-EG')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleResumeHeldCart(h)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold shrink-0"
                  >
                    استرجاع
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {pinModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50 print:hidden">
          <div className="bg-white rounded-2xl max-w-xs w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800 text-sm flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-amber-600" />
                موافقة المدير على الخصم
              </h3>
              <button
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmDiscountPin} className="space-y-3 text-xs">
              <p className="text-slate-500">
                الخصم يتجاوز 15%. أدخل رمز PIN للمدير لإتمام الفاتورة:
              </p>
              <input
                type="password"
                inputMode="numeric"
                autoFocus
                required
                placeholder="••••"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-center text-lg font-mono"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-bold"
              >
                اعتماد الخصم وحفظ الفاتورة
              </button>
            </form>
          </div>
        </div>
      )}

      <Receipt80mm
        storeName={storeName}
        sale={lastPrintedReceipt?.sale ?? null}
        items={lastPrintedReceipt?.items ?? []}
        customerName={lastPrintedReceipt?.customerName}
        tenderedPiasters={lastPrintedReceipt?.tenderedPiasters}
        changePiasters={lastPrintedReceipt?.changePiasters}
      />
    </div>
  );
}
