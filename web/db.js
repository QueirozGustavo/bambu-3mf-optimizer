/**
 * Local IndexedDB database for Sala de Máquinas 3D:
 *   - customers:    { id, name, whatsapp, email, document, address, notes, createdAt, updatedAt }
 *   - orders:       { id, customerId, customerName, customerWhatsapp, filename, description,
 *                     material, weightG, hours, qty, channel, costUnit, priceUnit, total,
 *                     profitTotal, status, paymentStatus, dueDate, leadTime, quoteText,
 *                     createdAt, updatedAt }
 *   - inventory:    { id, kind ("filament"|"product"|"supply"), name, category, brand, material,
 *                     colorName, colorHex, qty, unit, weightPerRollG, unitCost, salePrice,
 *                     printWeightG, printHours, paintHours, notes, createdAt, updatedAt }
 *   - transactions: { id, type ("income"|"expense"), category, description, amount, date,
 *                     orderId, inventoryId, notes, createdAt, updatedAt }
 *   - quotes:       { id, quoteNumber, validityDays, sellerName, sellerPhone, pixKey,
 *                     customerId, customerName, customerWhatsapp, customerEmail, leadTime,
 *                     items, globalDiscountPct, shipping, subtotal, total, notes,
 *                     createdAt, updatedAt }
 *
 * Includes an automatic in-memory fallback when IndexedDB is unavailable (e.g. Node tests).
 */

const DB_NAME = "sdm3d_studio_db";
const DB_VERSION = 4;
const STORE_CUSTOMERS = "customers";
const STORE_ORDERS = "orders";
const STORE_SPOOLS = "spools";
const STORE_INVENTORY = "inventory";
const STORE_TRANSACTIONS = "transactions";
const STORE_QUOTES = "quotes";
const STORE_CONSIGNMENT_STORES = "consignment_stores";
const STORE_CONSIGNMENTS = "consignments";

const STUDIO_STORAGE_KEY = "sdm3d_pricing_prefs_v1";
const STUDIO_SETTINGS_KEY = "sdm3d_studio_settings_v1";

export const ORDER_STATUSES = ["quote", "approved", "printing", "delivered", "cancelled"];
export const PAYMENT_STATUSES = ["pending", "partial", "paid"];
export const INVENTORY_KINDS = ["filament", "product", "supply"];
export const TRANSACTION_TYPES = ["income", "expense"];
export const CONSIGNMENT_STATUSES = ["active", "settled", "returned"];

export const DEFAULT_STUDIO_SETTINGS = {
  studioName: "Sala de Máquinas 3D",
  senderEmail: "",
  sellerPhone: "",
  pixKey: "",
  currency: "BRL",
  deadlineAlertDays: 3,
  autoSyncFinance: true,
};

let dbPromise = null;
const memStores = {
  [STORE_CUSTOMERS]: new Map(),
  [STORE_ORDERS]: new Map(),
  [STORE_SPOOLS]: new Map(),
  [STORE_INVENTORY]: new Map(),
  [STORE_TRANSACTIONS]: new Map(),
  [STORE_QUOTES]: new Map(),
  [STORE_CONSIGNMENT_STORES]: new Map(),
  [STORE_CONSIGNMENTS]: new Map(),
};

function hasIndexedDB() {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function makeId(prefix) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function openDB() {
  if (!hasIndexedDB()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) {
        const cs = db.createObjectStore(STORE_CUSTOMERS, { keyPath: "id" });
        cs.createIndex("name", "name", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_ORDERS)) {
        const os = db.createObjectStore(STORE_ORDERS, { keyPath: "id" });
        os.createIndex("customerId", "customerId", { unique: false });
        os.createIndex("status", "status", { unique: false });
        os.createIndex("createdAt", "createdAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SPOOLS)) {
        const ss = db.createObjectStore(STORE_SPOOLS, { keyPath: "id" });
        ss.createIndex("material", "material", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_INVENTORY)) {
        const inv = db.createObjectStore(STORE_INVENTORY, { keyPath: "id" });
        inv.createIndex("kind", "kind", { unique: false });
        inv.createIndex("name", "name", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_TRANSACTIONS)) {
        const tx = db.createObjectStore(STORE_TRANSACTIONS, { keyPath: "id" });
        tx.createIndex("type", "type", { unique: false });
        tx.createIndex("date", "date", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_QUOTES)) {
        const qs = db.createObjectStore(STORE_QUOTES, { keyPath: "id" });
        qs.createIndex("createdAt", "createdAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CONSIGNMENT_STORES)) {
        const cs = db.createObjectStore(STORE_CONSIGNMENT_STORES, { keyPath: "id" });
        cs.createIndex("name", "name", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CONSIGNMENTS)) {
        const cn = db.createObjectStore(STORE_CONSIGNMENTS, { keyPath: "id" });
        cn.createIndex("storeId", "storeId", { unique: false });
        cn.createIndex("status", "status", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
  return dbPromise;
}

async function getAllFromStore(storeName) {
  const db = await openDB();
  if (!db) {
    return Array.from(memStores[storeName].values());
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function putInStore(storeName, record) {
  const db = await openDB();
  if (!db) {
    memStores[storeName].set(record.id, { ...record });
    return { ...record };
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteFromStore(storeName, id) {
  const db = await openDB();
  if (!db) {
    memStores[storeName].delete(id);
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ---------------------------------------------------------------------------
// Studio Settings & Currency Formatting
// ---------------------------------------------------------------------------

export function getStudioSettings() {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_STUDIO_SETTINGS };
    const raw = localStorage.getItem(STUDIO_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_STUDIO_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_STUDIO_SETTINGS, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch {
    return { ...DEFAULT_STUDIO_SETTINGS };
  }
}

export function saveStudioSettings(partial) {
  const next = { ...getStudioSettings(), ...(partial || {}) };
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STUDIO_SETTINGS_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
  return next;
}

export function formatMoney(value, lang = "pt", currencyOverride = null) {
  const n = Number.isFinite(Number(value)) ? Number(value) : 0;
  const currency = currencyOverride || getStudioSettings().currency || "BRL";
  const locale = lang === "pt" ? "pt-BR" : "en-US";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    return `R$ ${n.toFixed(2)}`;
  }
}

// ---------------------------------------------------------------------------
// Customers API
// ---------------------------------------------------------------------------

export async function listCustomers() {
  const rows = await getAllFromStore(STORE_CUSTOMERS);
  return rows.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"));
}

export async function saveCustomer(data) {
  const now = new Date().toISOString();
  const name = String(data.name || "").trim();
  if (!name) throw new Error("Customer name is required");
  const record = {
    id: data.id || makeId("cust"),
    name,
    whatsapp: String(data.whatsapp || "").trim(),
    email: String(data.email || "").trim(),
    document: String(data.document || "").trim(),
    address: String(data.address || "").trim(),
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_CUSTOMERS, record);
}

export async function deleteCustomer(id) {
  if (!id) return;
  return deleteFromStore(STORE_CUSTOMERS, id);
}

// ---------------------------------------------------------------------------
// Orders / Quotes API
// ---------------------------------------------------------------------------

export async function listOrders() {
  const rows = await getAllFromStore(STORE_ORDERS);
  return rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export async function saveOrder(data) {
  const now = new Date().toISOString();
  const status = ORDER_STATUSES.includes(data.status) ? data.status : "quote";
  const paymentStatus = PAYMENT_STATUSES.includes(data.paymentStatus)
    ? data.paymentStatus
    : status === "delivered"
      ? "paid"
      : "pending";
  const record = {
    id: data.id || makeId("ord"),
    customerId: data.customerId || "",
    customerName: String(data.customerName || "").trim() || "Cliente avulso",
    customerWhatsapp: String(data.customerWhatsapp || "").trim(),
    filename: String(data.filename || "").trim(),
    description: String(data.description || "").trim() || "Peça 3D",
    material: String(data.material || "PLA").trim(),
    weightG: Number(data.weightG) || 0,
    hours: Number(data.hours) || 0,
    qty: Math.max(1, Number(data.qty) || 1),
    channel: String(data.channel || "direct"),
    costUnit: Number(data.costUnit) || 0,
    priceUnit: Number(data.priceUnit) || 0,
    total: Number(data.total) || 0,
    profitTotal: Number(data.profitTotal) || 0,
    status,
    paymentStatus,
    spoolId: String(data.spoolId || "").trim(),
    spoolLabel: String(data.spoolLabel || "").trim(),
    stockDeducted: Boolean(data.stockDeducted),
    dueDate: String(data.dueDate || "").trim(),
    leadTime: String(data.leadTime || "").trim(),
    quoteText: String(data.quoteText || ""),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  const saved = await putInStore(STORE_ORDERS, record);

  // Auto-sync paid/delivered order to Finance if enabled
  const settings = getStudioSettings();
  if (settings.autoSyncFinance && (saved.paymentStatus === "paid" || saved.status === "delivered") && saved.total > 0) {
    const existingTx = await listTransactions();
    const alreadySynced = existingTx.some((tx) => tx.orderId === saved.id);
    if (!alreadySynced) {
      await saveTransaction({
        type: "income",
        category: "Pedido 3D",
        description: `${saved.description} — ${saved.customerName}`,
        amount: saved.total,
        date: (saved.updatedAt || now).slice(0, 10),
        orderId: saved.id,
        notes: saved.filename ? `Arquivo: ${saved.filename}` : "",
      });
    }
  }
  return saved;
}

export async function updateOrderStatus(id, status) {
  if (!id || !ORDER_STATUSES.includes(status)) return null;
  const all = await listOrders();
  const existing = all.find((o) => o.id === id);
  if (!existing) return null;
  const paymentStatus = status === "delivered" ? "paid" : existing.paymentStatus || "pending";
  let stockDeducted = Boolean(existing.stockDeducted);
  if (!stockDeducted && existing.spoolId && (status === "printing" || status === "delivered")) {
    const usedG = Math.max(0, (Number(existing.weightG) || 0) * Math.max(1, Number(existing.qty) || 1));
    if (usedG > 0) {
      const updated = await deductSpoolGrams(existing.spoolId, usedG);
      if (updated) stockDeducted = true;
    }
  }
  return saveOrder({ ...existing, status, paymentStatus, stockDeducted });
}

export async function updateOrderPayment(id, paymentStatus) {
  if (!id || !PAYMENT_STATUSES.includes(paymentStatus)) return null;
  const all = await listOrders();
  const existing = all.find((o) => o.id === id);
  if (!existing) return null;
  return saveOrder({ ...existing, paymentStatus });
}

export async function deleteOrder(id) {
  if (!id) return;
  return deleteFromStore(STORE_ORDERS, id);
}

// ---------------------------------------------------------------------------
// Filament Spools Inventory API
// ---------------------------------------------------------------------------

export async function listSpools() {
  const rows = await getAllFromStore(STORE_SPOOLS);
  return rows.sort((a, b) => {
    const m = String(a.material || "").localeCompare(String(b.material || ""), "pt-BR");
    if (m !== 0) return m;
    return String(a.colorName || "").localeCompare(String(b.colorName || ""), "pt-BR");
  });
}

export async function saveSpool(data) {
  const now = new Date().toISOString();
  const colorName = String(data.colorName || "").trim();
  if (!colorName) throw new Error("Spool color name is required");
  const initialG = Math.max(1, Number(data.initialG) || 1000);
  const remainingG = Math.max(0, Number(data.remainingG ?? initialG));
  const record = {
    id: data.id || makeId("spool"),
    brand: String(data.brand || "").trim() || "Genérico",
    material: String(data.material || "PLA").trim().toUpperCase(),
    colorName,
    colorHex: String(data.colorHex || "#1C5F67").trim().toUpperCase(),
    initialG,
    remainingG: Number(remainingG.toFixed(1)),
    pricePerKg: Math.max(0, Number(data.pricePerKg) || 110),
    lowStockG: Math.max(0, Number(data.lowStockG ?? 200)),
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_SPOOLS, record);
}

export async function deductSpoolGrams(spoolId, grams) {
  if (!spoolId) return null;
  const all = await listSpools();
  const existing = all.find((s) => s.id === spoolId);
  if (!existing) return null;
  const nextRem = Math.max(0, Number(existing.remainingG || 0) - Number(grams || 0));
  return saveSpool({ ...existing, remainingG: Number(nextRem.toFixed(1)) });
}

export async function deleteSpool(id) {
  if (!id) return;
  return deleteFromStore(STORE_SPOOLS, id);
}

// ---------------------------------------------------------------------------
// Inventory API (Filaments, Products, Supplies)
// ---------------------------------------------------------------------------

export async function listInventory(kind = null) {
  const rows = await getAllFromStore(STORE_INVENTORY);
  const filtered = kind ? rows.filter((r) => r.kind === kind) : rows;
  return filtered.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"));
}

export async function saveInventoryItem(data, { logExpense = false } = {}) {
  const now = new Date().toISOString();
  const kind = INVENTORY_KINDS.includes(data.kind) ? data.kind : "filament";
  const name = String(data.name || "").trim();
  if (!name) throw new Error("Inventory item name is required");
  const isNew = !data.id;
  const record = {
    id: data.id || makeId("inv"),
    kind,
    name,
    category: String(data.category || "").trim(),
    brand: String(data.brand || "").trim(),
    material: String(data.material || (kind === "filament" ? "PLA" : "")).trim(),
    colorName: String(data.colorName || "").trim(),
    colorHex: String(data.colorHex || "#1C5F67").trim(),
    qty: Math.max(0, Number(data.qty) || 0),
    unit: String(data.unit || (kind === "filament" ? "rolos" : "un")).trim(),
    weightPerRollG: Math.max(0, Number(data.weightPerRollG) || (kind === "filament" ? 1000 : 0)),
    unitCost: Math.max(0, Number(data.unitCost) || 0),
    salePrice: Math.max(0, Number(data.salePrice) || 0),
    printWeightG: Math.max(0, Number(data.printWeightG) || 0),
    printHours: Math.max(0, Number(data.printHours) || 0),
    paintHours: Math.max(0, Number(data.paintHours) || 0),
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  const saved = await putInStore(STORE_INVENTORY, record);

  const settings = getStudioSettings();
  if (logExpense && isNew && settings.autoSyncFinance && saved.unitCost > 0 && saved.qty > 0 && kind !== "product") {
    await saveTransaction({
      type: "expense",
      category: kind === "filament" ? "Filamentos" : "Insumos",
      description: `Compra estoque: ${saved.name} (${saved.qty} ${saved.unit})`,
      amount: saved.unitCost * saved.qty,
      date: now.slice(0, 10),
      inventoryId: saved.id,
      notes: saved.brand ? `Marca: ${saved.brand}` : "",
    });
  }
  return saved;
}

export async function deleteInventoryItem(id) {
  if (!id) return;
  return deleteFromStore(STORE_INVENTORY, id);
}

// ---------------------------------------------------------------------------
// Finance Transactions API
// ---------------------------------------------------------------------------

export async function listTransactions() {
  const rows = await getAllFromStore(STORE_TRANSACTIONS);
  return rows.sort((a, b) => String(b.date || b.createdAt || "").localeCompare(String(a.date || a.createdAt || "")));
}

export async function saveTransaction(data) {
  const now = new Date().toISOString();
  const type = TRANSACTION_TYPES.includes(data.type) ? data.type : "income";
  const description = String(data.description || "").trim();
  if (!description) throw new Error("Transaction description is required");
  const record = {
    id: data.id || makeId("tx"),
    type,
    category: String(data.category || (type === "income" ? "Vendas" : "Operacional")).trim(),
    description,
    amount: Math.max(0, Number(data.amount) || 0),
    date: String(data.date || now.slice(0, 10)).slice(0, 10),
    orderId: String(data.orderId || ""),
    inventoryId: String(data.inventoryId || ""),
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_TRANSACTIONS, record);
}

export async function deleteTransaction(id) {
  if (!id) return;
  return deleteFromStore(STORE_TRANSACTIONS, id);
}

// ---------------------------------------------------------------------------
// Multi-Item Quotes API
// ---------------------------------------------------------------------------

export async function listQuotes() {
  const rows = await getAllFromStore(STORE_QUOTES);
  return rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export async function saveQuote(data) {
  const now = new Date().toISOString();
  const items = Array.isArray(data.items) ? data.items : [];
  const subtotal = items.reduce((sum, it) => {
    const q = Math.max(1, Number(it.qty) || 1);
    const p = Math.max(0, Number(it.unitPrice) || 0);
    const disc = Math.min(100, Math.max(0, Number(it.discountPct) || 0));
    return sum + q * p * (1 - disc / 100);
  }, 0);
  const globalDiscountPct = Math.min(100, Math.max(0, Number(data.globalDiscountPct) || 0));
  const shipping = Math.max(0, Number(data.shipping) || 0);
  const total = Math.max(0, subtotal * (1 - globalDiscountPct / 100) + shipping);

  const record = {
    id: data.id || makeId("quo"),
    quoteNumber: String(data.quoteNumber || `ORC-${Date.now().toString().slice(-5)}`).trim(),
    validityDays: Math.max(1, Number(data.validityDays) || 7),
    sellerName: String(data.sellerName || getStudioSettings().studioName).trim(),
    sellerPhone: String(data.sellerPhone || getStudioSettings().sellerPhone).trim(),
    pixKey: String(data.pixKey || getStudioSettings().pixKey).trim(),
    customerId: String(data.customerId || ""),
    customerName: String(data.customerName || "").trim() || "Cliente",
    customerWhatsapp: String(data.customerWhatsapp || "").trim(),
    customerEmail: String(data.customerEmail || "").trim(),
    leadTime: String(data.leadTime || "5 dias úteis").trim(),
    items,
    globalDiscountPct,
    shipping,
    subtotal: Number(subtotal.toFixed(2)),
    total: Number(total.toFixed(2)),
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_QUOTES, record);
}

export async function deleteQuote(id) {
  if (!id) return;
  return deleteFromStore(STORE_QUOTES, id);
}

// ---------------------------------------------------------------------------
// Consignment Stores & Consignment Lots API
// ---------------------------------------------------------------------------

export async function listConsignmentStores() {
  const rows = await getAllFromStore(STORE_CONSIGNMENT_STORES);
  return rows.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"));
}

export async function saveConsignmentStore(data) {
  const now = new Date().toISOString();
  const name = String(data.name || "").trim();
  if (!name) throw new Error("Store name is required");
  const record = {
    id: data.id || makeId("store"),
    name,
    contactName: String(data.contactName || "").trim(),
    email: String(data.email || "").trim(),
    whatsapp: String(data.whatsapp || "").trim(),
    document: String(data.document || "").trim(),
    address: String(data.address || "").trim(),
    commissionPct: Math.min(100, Math.max(0, Number(data.commissionPct) || 0)),
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_CONSIGNMENT_STORES, record);
}

export async function deleteConsignmentStore(id) {
  if (!id) return;
  return deleteFromStore(STORE_CONSIGNMENT_STORES, id);
}

export async function listConsignments() {
  const rows = await getAllFromStore(STORE_CONSIGNMENTS);
  return rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export async function saveConsignment(data) {
  const now = new Date().toISOString();
  const qtyLeft = Math.max(0, Number(data.qtyLeft) || 0);
  const qtySold = Math.max(0, Number(data.qtySold) || 0);
  const qtyLost = Math.max(0, Number(data.qtyLost) || 0);
  const qtyReturned = Math.max(0, Number(data.qtyReturned) || 0);
  const qtyInStore = Math.max(0, qtyLeft - qtySold - qtyLost - qtyReturned);
  const unitPrice = Math.max(0, Number(data.unitPrice) || 0);
  const commissionPct = Math.min(100, Math.max(0, Number(data.commissionPct) || 0));
  const netUnitForSold = unitPrice * (1 - commissionPct / 100);
  // Lost items are charged 100% of unitPrice (store bears full loss responsibility per contract)
  const amountDue = Number((qtySold * netUnitForSold + qtyLost * unitPrice).toFixed(2));
  const amountPaid = Math.max(0, Number(data.amountPaid) || 0);
  const status = CONSIGNMENT_STATUSES.includes(data.status)
    ? data.status
    : qtyInStore === 0 && amountPaid >= amountDue
      ? "settled"
      : "active";

  const record = {
    id: data.id || makeId("cons"),
    contractNumber: String(data.contractNumber || `CONS-${Date.now().toString().slice(-5)}`).trim(),
    storeId: String(data.storeId || ""),
    storeName: String(data.storeName || "").trim() || "Estabelecimento",
    storeEmail: String(data.storeEmail || "").trim(),
    storeDocument: String(data.storeDocument || "").trim(),
    storeContact: String(data.storeContact || "").trim(),
    storeAddress: String(data.storeAddress || "").trim(),
    itemName: String(data.itemName || "").trim() || "Chaveiros 3D",
    qtyLeft,
    qtySold,
    qtyLost,
    qtyReturned,
    qtyInStore,
    unitPrice,
    commissionPct,
    amountDue,
    amountPaid,
    startDate: String(data.startDate || now.slice(0, 10)).slice(0, 10),
    nextCheckDate: String(data.nextCheckDate || "").slice(0, 10),
    contractSentAt: String(data.contractSentAt || ""),
    status,
    notes: String(data.notes || "").trim(),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_CONSIGNMENTS, record);
}

export async function recordConsignmentPayment(id, paymentAmount) {
  const all = await listConsignments();
  const existing = all.find((c) => c.id === id);
  if (!existing) return null;
  const add = Math.max(0, Number(paymentAmount) || 0);
  if (add <= 0) return existing;
  const updated = await saveConsignment({
    ...existing,
    amountPaid: Number(((Number(existing.amountPaid) || 0) + add).toFixed(2)),
  });
  const settings = getStudioSettings();
  if (settings.autoSyncFinance) {
    await saveTransaction({
      type: "income",
      category: "Consignados",
      description: `Acerto consignação #${updated.contractNumber} — ${updated.storeName}`,
      amount: add,
      date: new Date().toISOString().slice(0, 10),
      notes: `${updated.itemName} (vendidos: ${updated.qtySold}, perdas: ${updated.qtyLost})`,
    });
  }
  return updated;
}

export async function deleteConsignment(id) {
  if (!id) return;
  return deleteFromStore(STORE_CONSIGNMENTS, id);
}

// ---------------------------------------------------------------------------
// WhatsApp URL helper
// ---------------------------------------------------------------------------

export function buildWhatsAppUrl(phone, text) {
  const digits = String(phone || "").replace(/\D+/g, "");
  let fullDigits = digits;
  // Auto-prepend Brazil country code 55 for 10/11-digit local numbers
  if (digits.length === 10 || digits.length === 11) {
    fullDigits = `55${digits}`;
  }
  const encoded = encodeURIComponent(String(text || ""));
  return fullDigits ? `https://wa.me/${fullDigits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

// ---------------------------------------------------------------------------
// Backup (JSON) & Excel Export (UTF-8 BOM CSV)
// ---------------------------------------------------------------------------

export async function exportBackupJson() {
  const [customers, orders, spools, inventory, transactions, quotes, consignmentStores, consignments] =
    await Promise.all([
      listCustomers(),
      listOrders(),
      listSpools(),
      listInventory(),
      listTransactions(),
      listQuotes(),
      listConsignmentStores(),
      listConsignments(),
    ]);
  let pricingPrefs = null;
  try {
    const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
    pricingPrefs = raw ? JSON.parse(raw) : null;
  } catch {
    pricingPrefs = null;
  }
  return JSON.stringify(
    {
      schema: "sdm3d-backup-v3",
      exportedAt: new Date().toISOString(),
      customers,
      orders,
      spools,
      inventory,
      transactions,
      quotes,
      consignmentStores,
      consignments,
      studioSettings: getStudioSettings(),
      pricingPrefs,
    },
    null,
    2
  );
}

export async function importBackupJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid backup JSON");
  }
  const customers = Array.isArray(parsed.customers) ? parsed.customers : [];
  const orders = Array.isArray(parsed.orders) ? parsed.orders : [];
  const spools = Array.isArray(parsed.spools) ? parsed.spools : [];
  const inventory = Array.isArray(parsed.inventory) ? parsed.inventory : [];
  const transactions = Array.isArray(parsed.transactions) ? parsed.transactions : [];
  const quotes = Array.isArray(parsed.quotes) ? parsed.quotes : [];
  const consignmentStores = Array.isArray(parsed.consignmentStores) ? parsed.consignmentStores : [];
  const consignments = Array.isArray(parsed.consignments) ? parsed.consignments : [];

  let cCount = 0;
  let oCount = 0;
  let sCount = 0;
  let iCount = 0;
  let tCount = 0;
  let qCount = 0;

  for (const c of customers) {
    if (c && c.name) {
      await saveCustomer(c);
      cCount += 1;
    }
  }
  for (const o of orders) {
    if (o && (o.description || o.filename)) {
      await putInStore(STORE_ORDERS, o);
      oCount += 1;
    }
  }
  for (const s of spools) {
    if (s && s.colorName) {
      await saveSpool(s);
      sCount += 1;
    }
  }
  for (const item of inventory) {
    if (item && item.name) {
      await saveInventoryItem(item, { logExpense: false });
      iCount += 1;
    }
  }
  for (const tx of transactions) {
    if (tx && tx.description) {
      await saveTransaction(tx);
      tCount += 1;
    }
  }
  for (const q of quotes) {
    if (q && q.quoteNumber) {
      await saveQuote(q);
      qCount += 1;
    }
  }
  for (const st of consignmentStores) {
    if (st && st.name) {
      await saveConsignmentStore(st);
    }
  }
  for (const cn of consignments) {
    if (cn && cn.itemName) {
      await saveConsignment(cn);
    }
  }
  if (parsed.studioSettings && typeof parsed.studioSettings === "object") {
    saveStudioSettings(parsed.studioSettings);
  }
  if (parsed.pricingPrefs && typeof parsed.pricingPrefs === "object") {
    try {
      localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(parsed.pricingPrefs));
    } catch {
      // ignore storage errors
    }
  }
  return {
    customersImported: cCount,
    ordersImported: oCount,
    spoolsImported: sCount,
    inventoryImported: iCount,
    transactionsImported: tCount,
    quotesImported: qCount,
  };
}

function csvCell(val) {
  const s = String(val ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

export async function exportOrdersCsv() {
  const orders = await listOrders();
  const headers = [
    "Data",
    "Entrega",
    "Cliente",
    "WhatsApp",
    "Peça",
    "Arquivo 3MF",
    "Material",
    "Peso (g)",
    "Tempo (h)",
    "Qtd",
    "Canal",
    "Custo Unit (R$)",
    "Preço Unit (R$)",
    "Total (R$)",
    "Lucro Total (R$)",
    "Pagamento",
    "Status",
  ];
  const lines = [headers.map(csvCell).join(";")];
  for (const o of orders) {
    const row = [
      (o.createdAt || "").slice(0, 10),
      o.dueDate || "",
      o.customerName,
      o.customerWhatsapp,
      o.description,
      o.filename,
      o.material,
      Number(o.weightG || 0).toFixed(1).replace(".", ","),
      Number(o.hours || 0).toFixed(2).replace(".", ","),
      o.qty,
      o.channel,
      Number(o.costUnit || 0).toFixed(2).replace(".", ","),
      Number(o.priceUnit || 0).toFixed(2).replace(".", ","),
      Number(o.total || 0).toFixed(2).replace(".", ","),
      Number(o.profitTotal || 0).toFixed(2).replace(".", ","),
      o.paymentStatus || "pending",
      o.status,
    ];
    lines.push(row.map(csvCell).join(";"));
  }
  return "\uFEFF" + lines.join("\r\n");
}

export async function exportCustomersCsv() {
  const customers = await listCustomers();
  const headers = ["Nome", "WhatsApp", "E-mail", "CPF/CNPJ", "Endereço", "Notas", "Criado em"];
  const lines = [headers.map(csvCell).join(";")];
  for (const c of customers) {
    lines.push(
      [c.name, c.whatsapp, c.email, c.document || "", c.address, c.notes, (c.createdAt || "").slice(0, 10)]
        .map(csvCell)
        .join(";")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}

export async function exportInventoryCsv() {
  const items = await listInventory();
  const headers = [
    "Tipo",
    "Nome",
    "Material/Categoria",
    "Marca",
    "Cor",
    "Qtd",
    "Unidade",
    "Peso/Rolo (g)",
    "Custo Unit (R$)",
    "Preço Venda (R$)",
    "Notas",
  ];
  const lines = [headers.map(csvCell).join(";")];
  for (const i of items) {
    lines.push(
      [
        i.kind,
        i.name,
        i.material || i.category,
        i.brand,
        i.colorName || i.colorHex,
        i.qty,
        i.unit,
        i.weightPerRollG || "",
        Number(i.unitCost || 0).toFixed(2).replace(".", ","),
        Number(i.salePrice || 0).toFixed(2).replace(".", ","),
        i.notes,
      ]
        .map(csvCell)
        .join(";")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}

export async function exportFinanceCsv() {
  const txs = await listTransactions();
  const headers = ["Data", "Tipo", "Categoria", "Descrição", "Valor (R$)", "Observações"];
  const lines = [headers.map(csvCell).join(";")];
  for (const tx of txs) {
    lines.push(
      [
        tx.date,
        tx.type === "income" ? "Entrada" : "Saída",
        tx.category,
        tx.description,
        Number(tx.amount || 0).toFixed(2).replace(".", ","),
        tx.notes,
      ]
        .map(csvCell)
        .join(";")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}

export async function exportSpoolsCsv() {
  const spools = await listSpools();
  const headers = [
    "Marca",
    "Material",
    "Cor",
    "Hex",
    "Inicial (g)",
    "Restante (g)",
    "Preço (R$/kg)",
    "Alerta Baixo (g)",
    "Notas",
  ];
  const lines = [headers.map(csvCell).join(";")];
  for (const s of spools) {
    lines.push(
      [
        s.brand,
        s.material,
        s.colorName,
        s.colorHex,
        Number(s.initialG || 0).toFixed(0),
        Number(s.remainingG || 0).toFixed(1).replace(".", ","),
        Number(s.pricePerKg || 0).toFixed(2).replace(".", ","),
        Number(s.lowStockG || 0).toFixed(0),
        s.notes,
      ]
        .map(csvCell)
        .join(";")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}
