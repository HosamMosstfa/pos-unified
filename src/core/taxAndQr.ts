function encodeTlvField(tag: number, value: string): Uint8Array {
  const valBytes = new TextEncoder().encode(value);
  const result = new Uint8Array(2 + valBytes.length);
  result[0] = tag;
  result[1] = valBytes.length;
  result.set(valBytes, 2);
  return result;
}

/**
 * يولد نص TLV Base64 القياسي للفاتورة الضريبية (ZATCA / ETA)
 */
export function generateInvoiceTlvBase64(params: {
  sellerName: string;
  vatNumber: string;
  timestampIso: string;
  totalWithVat: string;
  vatAmount: string;
}): string {
  const chunks = [
    encodeTlvField(1, params.sellerName || 'المتجر'),
    encodeTlvField(2, params.vatNumber || '000000000000000'),
    encodeTlvField(3, params.timestampIso),
    encodeTlvField(4, params.totalWithVat),
    encodeTlvField(5, params.vatAmount),
  ];

  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  let binary = '';
  for (let i = 0; i < merged.length; i++) {
    binary += String.fromCharCode(merged[i]);
  }
  return btoa(binary);
}

/**
 * حساب ضريبة القيمة المضافة بالقروش بدقة الأعداد الصحيحة
 */
export function calculateVatPiasters(
  netTotalPiasters: number,
  vatPercent: number,
  includedInPrice: boolean,
): { basePiasters: number; vatPiasters: number; grandTotalPiasters: number } {
  if (!vatPercent || vatPercent <= 0 || netTotalPiasters <= 0) {
    return {
      basePiasters: netTotalPiasters,
      vatPiasters: 0,
      grandTotalPiasters: netTotalPiasters,
    };
  }

  if (includedInPrice) {
    const base = Math.round((netTotalPiasters * 100) / (100 + vatPercent));
    const vat = netTotalPiasters - base;
    return { basePiasters: base, vatPiasters: vat, grandTotalPiasters: netTotalPiasters };
  }

  const vat = Math.round((netTotalPiasters * vatPercent) / 100);
  return {
    basePiasters: netTotalPiasters,
    vatPiasters: vat,
    grandTotalPiasters: netTotalPiasters + vat,
  };
}

/**
 * حساب المتوسط المرجح للتكلفة (Weighted Average Cost) عند استلام مشتريات جديدة
 */
export function calculateWeightedAverageCost(params: {
  currentStockQty: number;
  currentCostPiasters: number;
  purchasedQty: number;
  newUnitCostPiasters: number;
}): number {
  const safeOldQty = Math.max(0, params.currentStockQty);
  const totalQty = safeOldQty + params.purchasedQty;
  if (totalQty <= 0) return params.newUnitCostPiasters;

  const totalValue =
    safeOldQty * params.currentCostPiasters + params.purchasedQty * params.newUnitCostPiasters;
  return Math.round(totalValue / totalQty);
}

// ============================================================================
// مولد مصفوفة QR Code (ISO/IEC 18004 - Byte Mode - ECC Level L - Versions 1..8)
// يعمل بدون إنترنت 100% لطباعة رمز الفاتورة الضريبية على طابعات 80mm
// ============================================================================

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function getRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsEcc(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = getRsGenerator(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const coef = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    if (coef !== 0) {
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], coef);
      }
    }
  }
  return res;
}

interface QrVersionSpec {
  version: number;
  size: number;
  dataCap: number;
  ecPerBlock: number;
  blocks: number;
  align: number[];
  versionBits?: number;
}

const QR_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCap: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { version: 2, size: 25, dataCap: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataCap: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataCap: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { version: 5, size: 37, dataCap: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { version: 6, size: 41, dataCap: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  {
    version: 7,
    size: 45,
    dataCap: 156,
    ecPerBlock: 20,
    blocks: 2,
    align: [6, 22, 38],
    versionBits: 0x07c94,
  },
  {
    version: 8,
    size: 49,
    dataCap: 194,
    ecPerBlock: 24,
    blocks: 2,
    align: [6, 24, 42],
    versionBits: 0x085bc,
  },
];

export function buildQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_SPECS.find((s) => bytes.length + 2 <= s.dataCap) ?? QR_SPECS[QR_SPECS.length - 1];
  const payload = bytes.slice(0, spec.dataCap - 2);

  // 1. بناء تيار البتات (Byte mode indicator 0100 + 8-bit length + bytes + terminator)
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  pushBits(0, Math.min(4, spec.dataCap * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = new Uint8Array(spec.dataCap);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    dataCodewords[i] = byte;
  }

  let padIdx = 0;
  for (let i = bits.length / 8; i < spec.dataCap; i++) {
    dataCodewords[i] = padIdx % 2 === 0 ? 0xec : 0x11;
    padIdx++;
  }

  // 2. تقسيم البلوكات وحساب تصحيح الأخطاء Reed-Solomon
  const blockDataLen = spec.dataCap / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataCodewords.slice(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEcc(slice, spec.ecPerBlock));
  }

  const finalBytes: number[] = [];
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }

  // 3. تهيئة مصفوفة QR والأنماط الوظيفية
  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = dark;
      isFunc[r][c] = true;
    }
  };

  const drawFinder = (row: number, col: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        setFunc(r, c, inOuter && (onBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // أنماط المحاذاة (Alignment Patterns)
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // أنماط التوقيت (Timing Patterns)
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // معلومات النسخة (Version Info للإصدارات >= 7)
  if (spec.versionBits) {
    for (let i = 0; i < 18; i++) {
      const bit = ((spec.versionBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // معلومات التنسيق (ECC Level L + Mask 0 => 0x77C4)
  const formatBits = 0x77c4;
  for (let i = 0; i <= 5; i++) setFunc(8, i, ((formatBits >>> i) & 1) === 1);
  setFunc(8, 7, ((formatBits >>> 6) & 1) === 1);
  setFunc(8, 8, ((formatBits >>> 7) & 1) === 1);
  setFunc(7, 8, ((formatBits >>> 8) & 1) === 1);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((formatBits >>> i) & 1) === 1);

  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((formatBits >>> i) & 1) === 1);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((formatBits >>> i) & 1) === 1);
  setFunc(size - 8, 8, true);

  // 4. توزيع البتات المتعرج + قناع Mask 0 ((r + c) % 2 === 0)
  let bitIndex = 0;
  const totalBits = finalBytes.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = finalBytes[bitIndex >>> 3];
          dark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }

  return modules;
}
