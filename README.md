# Unified POS | الكاشير الموحد

Offline-first point-of-sale and inventory system for supermarkets and grocery stores, with an Arabic RTL interface. It keeps working without internet and syncs to the cloud when the connection returns.

> نظام نقاط بيع ومخزون للسوبر ماركت، واجهته عربية بالكامل، بيشتغل بدون إنترنت وبيرفع البيانات لـ Supabase أول ما الاتصال يرجع.

<!-- TODO: add a screenshot -->
<!-- ![POS screen](docs/screenshots/pos.png) -->

**Live demo:** `TODO: add your Netlify URL`

---

## Features

**Cashier (POS)**
- Barcode scanning (keyboard-wedge scanners), product search, quick products
- Unit and pack selling with pack price, wholesale price by quantity
- Weighted-item barcodes with a configurable scale prefix
- Held carts, discounts, customer on the invoice
- Payment by cash, card, credit (customer account), or split
- Stock check at checkout and expiry-date check when adding items
- 80mm thermal receipt with a sequential invoice number and VAT per rate
- ZATCA Phase 1 style QR on the receipt

**Products and inventory**
- Products with category, cost, price, minimum stock, expiry dates, per-product VAT rate
- Stock is a ledger of movements (purchase, sale, adjustment), so every change is traceable
- Inventory count and adjustments, 50x25mm barcode label printing

**Customers, suppliers, purchases**
- Customer credit accounts with credit limit and ledger
- Suppliers, purchase invoices, supplier ledger, weighted-average cost update

**Returns and exchange**
- Returns with refund method (cash, credit note, exchange), resellable or damaged condition

**Shifts and reports**
- Open and close shifts with opening cash, cash count by denomination, expected vs actual
- X and Z reports, variance note required above a threshold, optional blind close
- Shift expenses

**Security and roles**
- Login through Supabase Auth, role per store member: owner, manager, cashier
- Cashiers cannot see cost or edit products and stock; manager PIN for sensitive actions
- PIN stored as a salted PBKDF2 hash, lockout after repeated failures
- Audit log for discounts, returns, price changes, stock adjustments, shift close, settings, restores

**Offline and sync**
- All data lives in the browser (IndexedDB through Dexie), the app runs fully offline
- Changes go to an outbox and are pushed to Supabase in dependency order with retry and backoff
- Delta pull from Supabase every 15 seconds and when the browser comes back online
- Installable PWA, JSON backup and restore from Settings

## Tech stack

| Area | Tools |
| --- | --- |
| UI | React 19, TypeScript, Tailwind CSS 4, lucide-react |
| Build | Vite, vite-plugin-pwa |
| Local data | Dexie (IndexedDB) |
| Cloud | Supabase (Auth, Postgres) |

## Project structure

```
src/
  core/            types, money, permissions, security (PIN), tax and QR, invoice numbering
  features/        pos, products, inventory, customers, suppliers, returns, shifts-reports, settings, auth
  infrastructure/
    db/            Dexie schema and aggregators
    sync/          outbox push and delta pull
    supabase/      client
    print/         80mm receipt, return receipt, barcode label
    hardware/      barcode scanner hook
  shared/components/   app shell, command palette, settings modal, pagination
```

## Getting started

Requirements: a recent Node.js LTS and a Supabase project.

```bash
npm install
# create a .env file in the project root with the two values below
npm run dev
```

`.env`:

```
VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR-ANON-PUBLIC-KEY
```

Use the **anon public** key only. Never put the `service_role` key in the frontend or in Git.

Without these variables the app still runs in local-only mode (no sync).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Type-check and production build into `dist/` |
| `npm run lint` | ESLint |
| `npm run preview` | Serve the production build locally |

## Database setup (Supabase)

1. Create the tables the app syncs: `products`, `customers`, `suppliers`, `shifts`, `sales`, `sale_items`, `payments`, `stock_movements`, `customer_ledger`, `sale_returns`, `purchase_invoices`, `supplier_ledger`, `shift_expenses`, `audit_logs`, plus `stores` and `store_members (user_id, store_id, role)`. Column names match the interfaces in `src/core/types.ts`.
2. Run the migration SQL for invoice numbers and VAT columns (`products.vat_percent`, `sales.invoice_no`, `sale_items.vat_percent`, `sale_items.vat_piasters`).
3. Enable Row Level Security with policies keyed on `store_members`, so each user only reads and writes their own store.
4. Add each user to `store_members` from the Supabase dashboard with a role.

`TODO: add the schema and RLS SQL files to a /supabase folder and link them here.`

## Deployment (Netlify)

- Build command: `npm run build`
- Publish directory: `dist`
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (Vite reads them at build time, so redeploy after changing them)
- In Supabase, add your site URL under Authentication > URL Configuration

## How data and money work

- Money is stored as integer piasters (1 EGP = 100), never as floats.
- Stock balance = sum of `stock_movements` for the product.
- Invoice numbers are sequential without gaps per device (device code + counter). They are not unique-sequential across devices.
- Sync is last-write-wins by record id. Records with pending local changes are not overwritten by a pull.

## Known limitations

- Receipt QR follows ZATCA Phase 1 (Saudi). Egyptian ETA e-receipt integration is not implemented.
- Returns do not record VAT separately.
- Invoices created before invoice numbering have no invoice number.
- Printing is browser print, tuned for 80mm thermal paper; test on your own printer.
- There is no automated test suite yet.

## Roadmap

- [ ] ETA e-receipt integration (Egypt)
- [ ] Automated tests for money, tax and sync logic
- [ ] Mobile-friendly tables
- [ ] Reports export (CSV and PDF)

## License

`TODO: choose a license (or keep the repository private and all rights reserved).`
