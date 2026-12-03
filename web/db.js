/**
 * Local IndexedDB database for Sala de Máquinas 3D:
 *   - customers: { id, name, whatsapp, email, address, notes, createdAt, updatedAt }
 *   - orders:    { id, customerId, customerName, customerWhatsapp, filename, description,
 *                  material, weightG, hours, qty, channel, costUnit, priceUnit, total,
 *                  profitTotal, status, leadTime, quoteText, createdAt, updatedAt }
 *
 * Includes an automatic in-memory fallback when IndexedDB is unavailable (e.g. Node tests).
 */

const DB_NAME = "sdm3d_studio_db";
const DB_VERSION = 2;
const STORE_CUSTOMERS = "customers";
const STORE_ORDERS = "orders";
const STORE_SPOOLS = "spools";
const STUDIO_STORAGE_KEY = "sdm3d_pricing_prefs_v1";

export const ORDER_STATUSES = ["quote", "approved", "printing", "delivered", "cancelled"];

let dbPromise = null;
const memStores = {
  [STORE_CUSTOMERS]: new Map(),
  [STORE_ORDERS]: new Map(),
  [STORE_SPOOLS]: new Map(),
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
    spoolId: String(data.spoolId || "").trim(),
    spoolLabel: String(data.spoolLabel || "").trim(),
    stockDeducted: Boolean(data.stockDeducted),
    leadTime: String(data.leadTime || "").trim(),
    quoteText: String(data.quoteText || ""),
    createdAt: data.createdAt || now,
    updatedAt: now,
  };
  return putInStore(STORE_ORDERS, record);
}

export async function updateOrderStatus(id, status) {
  if (!id || !ORDER_STATUSES.includes(status)) return null;
  const all = await listOrders();
  const existing = all.find((o) => o.id === id);
  if (!existing) return null;

  let stockDeducted = Boolean(existing.stockDeducted);
  if (
    !stockDeducted &&
    existing.spoolId &&
    (status === "printing" || status === "delivered")
  ) {
    const usedG = Math.max(0, (Number(existing.weightG) || 0) * Math.max(1, Number(existing.qty) || 1));
    if (usedG > 0) {
      const updated = await deductSpoolGrams(existing.spoolId, usedG);
      if (updated) stockDeducted = true;
    }
  }
  return saveOrder({ ...existing, status, stockDeducted });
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
  const [customers, orders, spools] = await Promise.all([listCustomers(), listOrders(), listSpools()]);
  let pricingPrefs = null;
  try {
    const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
    pricingPrefs = raw ? JSON.parse(raw) : null;
  } catch {
    pricingPrefs = null;
  }
  return JSON.stringify(
    {
      schema: "sdm3d-backup-v2",
      exportedAt: new Date().toISOString(),
      customers,
      orders,
      spools,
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
  let cCount = 0;
  let oCount = 0;
  let sCount = 0;

  for (const c of customers) {
    if (c && c.name) {
      await saveCustomer(c);
      cCount += 1;
    }
  }
  for (const o of orders) {
    if (o && (o.description || o.filename)) {
      await saveOrder(o);
      oCount += 1;
    }
  }
  for (const s of spools) {
    if (s && s.colorName) {
      await saveSpool(s);
      sCount += 1;
    }
  }
  if (parsed.pricingPrefs && typeof parsed.pricingPrefs === "object") {
    try {
      localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(parsed.pricingPrefs));
    } catch {
      // ignore storage errors
    }
  }
  return { customersImported: cCount, ordersImported: oCount, spoolsImported: sCount };
}

function csvCell(val) {
  const s = String(val ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

export async function exportOrdersCsv() {
  const orders = await listOrders();
  const headers = [
    "Data",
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
    "Status",
  ];
  const lines = [headers.map(csvCell).join(";")];
  for (const o of orders) {
    const row = [
      (o.createdAt || "").slice(0, 10),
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
      o.status,
    ];
    lines.push(row.map(csvCell).join(";"));
  }
  return "\uFEFF" + lines.join("\r\n");
}

export async function exportCustomersCsv() {
  const customers = await listCustomers();
  const headers = ["Nome", "WhatsApp", "E-mail", "Endereço", "Notas", "Criado em"];
  const lines = [headers.map(csvCell).join(";")];
  for (const c of customers) {
    lines.push(
      [c.name, c.whatsapp, c.email, c.address, c.notes, (c.createdAt || "").slice(0, 10)]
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
