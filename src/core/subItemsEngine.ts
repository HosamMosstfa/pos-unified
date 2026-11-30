import type { CartItem, Product, ProductSubItem, SaleReturnItem, StockMovement } from './types';

function roundQty(value: number): number {
  return Number(value.toFixed(3));
}

export function normalizeSubItems(items?: ProductSubItem[]): ProductSubItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const merged = new Map<string, ProductSubItem>();

  for (const raw of items) {
    if (
      !raw ||
      !raw.sub_product_id ||
      !Number.isFinite(raw.qty_per_unit) ||
      raw.qty_per_unit <= 0
    ) {
      continue;
    }
    const mode = raw.deduct_mode === 'per_line' ? 'per_line' : 'per_unit';
    const key = `${raw.sub_product_id}:${mode}`;
    const existing = merged.get(key);
    if (existing) {
      existing.qty_per_unit = roundQty(existing.qty_per_unit + raw.qty_per_unit);
      existing.restore_on_return =
        existing.restore_on_return !== false && raw.restore_on_return !== false;
    } else {
      merged.set(key, {
        sub_product_id: raw.sub_product_id,
        qty_per_unit: roundQty(raw.qty_per_unit),
        deduct_mode: mode,
        restore_on_return: raw.restore_on_return !== false,
      });
    }
  }

  return Array.from(merged.values());
}

export function wouldCreateSubItemCycle(
  parentProductId: string,
  candidateSubProductId: string,
  productsById: Map<string, Product>,
): boolean {
  if (!parentProductId || !candidateSubProductId) return false;
  if (parentProductId === candidateSubProductId) return true;

  const visited = new Set<string>();
  const stack: string[] = [candidateSubProductId];

  while (stack.length > 0) {
    const currentId = stack.pop()!;
    if (currentId === parentProductId) return true;
    if (visited.has(currentId)) continue;
    visited.add(currentId);

    const currentProduct = productsById.get(currentId);
    for (const sub of normalizeSubItems(currentProduct?.sub_items)) {
      if (!visited.has(sub.sub_product_id)) {
        stack.push(sub.sub_product_id);
      }
    }
  }

  return false;
}

export function computeSubItemDeductionQty(rule: ProductSubItem, parentQty: number): number {
  if (parentQty <= 0 || rule.qty_per_unit <= 0) return 0;
  if (rule.deduct_mode === 'per_line') {
    return roundQty(rule.qty_per_unit);
  }
  return roundQty(rule.qty_per_unit * parentQty);
}

export function getSubItemCostPiasters(
  product: Product,
  productsById: Map<string, Product>,
): number {
  const subs = normalizeSubItems(product.sub_items);
  if (subs.length === 0) return product.cost_piasters;

  let total = 0;
  for (const sub of subs) {
    const child = productsById.get(sub.sub_product_id);
    if (child) {
      total += Math.round(child.cost_piasters * sub.qty_per_unit);
    }
  }
  return total > 0 ? total : product.cost_piasters;
}

export function getEffectiveAvailableStock(
  product: Product,
  stockMap: Record<string, number>,
  productsById: Map<string, Product>,
): number {
  const subs = normalizeSubItems(product.sub_items);
  if (subs.length === 0) {
    return stockMap[product.id] ?? 0;
  }

  let maxFromSubs = Number.POSITIVE_INFINITY;
  for (const sub of subs) {
    const subStock = stockMap[sub.sub_product_id] ?? 0;
    const possible =
      sub.deduct_mode === 'per_line'
        ? subStock >= sub.qty_per_unit
          ? Number.POSITIVE_INFINITY
          : 0
        : Math.floor(subStock / sub.qty_per_unit);
    if (possible < maxFromSubs) {
      maxFromSubs = possible;
    }
  }

  if (!Number.isFinite(maxFromSubs)) {
    return stockMap[product.id] ?? 0;
  }

  const childExists = subs.some((s) => productsById.has(s.sub_product_id));
  return childExists ? Math.max(0, maxFromSubs) : (stockMap[product.id] ?? 0);
}

export function expandCartSubItemMovements(params: {
  storeId: string;
  cartItems: CartItem[];
  productsById: Map<string, Product>;
  saleRef: string;
  createdAt: string;
}): StockMovement[] {
  const totals = new Map<string, { qty: number; sources: Set<string> }>();

  const collect = (product: Product, soldQty: number, rootName: string, ancestors: Set<string>) => {
    const subs = normalizeSubItems(product.sub_items);
    for (const rule of subs) {
      if (ancestors.has(rule.sub_product_id)) continue;
      const deducted = computeSubItemDeductionQty(rule, soldQty);
      if (deducted <= 0) continue;

      const child = params.productsById.get(rule.sub_product_id);
      const childSubs = normalizeSubItems(child?.sub_items);

      if (child && childSubs.length > 0) {
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(rule.sub_product_id);
        collect(child, deducted, rootName, nextAncestors);
      } else {
        const entry = totals.get(rule.sub_product_id) ?? { qty: 0, sources: new Set<string>() };
        entry.qty = roundQty(entry.qty + deducted);
        entry.sources.add(rootName);
        totals.set(rule.sub_product_id, entry);
      }
    }
  };

  for (const line of params.cartItems) {
    if (line.qty <= 0) continue;
    collect(line.product, line.qty, line.product.name, new Set([line.product.id]));
  }

  const movements: StockMovement[] = [];
  for (const [subProductId, info] of totals.entries()) {
    if (info.qty <= 0) continue;
    const sourceNames = Array.from(info.sources).join('، ');
    movements.push({
      id: crypto.randomUUID(),
      store_id: params.storeId,
      product_id: subProductId,
      type: 'sale',
      qty_delta: -info.qty,
      note: `خصم مكون فرعي (${sourceNames}) — فاتورة ${params.saleRef}`,
      created_at: params.createdAt,
    });
  }

  return movements;
}

export function expandReturnSubItemMovements(params: {
  storeId: string;
  returnedItems: SaleReturnItem[];
  productsById: Map<string, Product>;
  saleRef: string;
  createdAt: string;
}): StockMovement[] {
  const totals = new Map<string, { qty: number; sources: Set<string> }>();

  for (const item of params.returnedItems) {
    if (item.qty <= 0 || item.condition === 'damaged') continue;
    const parentProduct = params.productsById.get(item.product_id);
    if (!parentProduct) continue;

    for (const rule of normalizeSubItems(parentProduct.sub_items)) {
      if (rule.restore_on_return === false) continue;
      const restored = computeSubItemDeductionQty(rule, item.qty);
      if (restored <= 0) continue;

      const entry = totals.get(rule.sub_product_id) ?? { qty: 0, sources: new Set<string>() };
      entry.qty = roundQty(entry.qty + restored);
      entry.sources.add(item.product_name);
      totals.set(rule.sub_product_id, entry);
    }
  }

  const movements: StockMovement[] = [];
  for (const [subProductId, info] of totals.entries()) {
    if (info.qty <= 0) continue;
    const sourceNames = Array.from(info.sources).join('، ');
    movements.push({
      id: crypto.randomUUID(),
      store_id: params.storeId,
      product_id: subProductId,
      type: 'adjustment',
      qty_delta: info.qty,
      note: `استرداد مكون فرعي (${sourceNames}) — مرتجع ${params.saleRef}`,
      created_at: params.createdAt,
    });
  }

  return movements;
}
