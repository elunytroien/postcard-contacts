/* 持久化层：IndexedDB 为主，localStorage 兜底（隐私模式等受限环境）。
   联系人数量级很小（几百条），采用「一次全量读写」策略，避免索引与游标的复杂度。 */

const DB_NAME = 'postcard-book';
const DB_VERSION = 1;
const STORE = 'kv';
const RECORD_KEY = 'contacts';
const LS_KEY = 'postcard-book:contacts';

let dbPromise = null;
let fallbackToLS = false;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('IndexedDB 不可用'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function idbRequest(mode, run) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = run(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function readLS() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLS(list) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export const storageMode = () => (fallbackToLS ? 'localStorage' : 'IndexedDB');

/** 读取全部联系人；首次运行或 IndexedDB 异常时切换到兜底方案。 */
export async function loadContacts() {
  let list = null;

  if (!fallbackToLS) {
    try {
      list = await idbRequest('readonly', (store) => store.get(RECORD_KEY));
    } catch {
      fallbackToLS = true;
    }
  }

  if (!Array.isArray(list)) {
    // 兜底：旧数据在 localStorage 里，或 IndexedDB 刚初始化
    const legacy = readLS();
    list = Array.isArray(legacy) ? legacy : [];
    if (!fallbackToLS && list.length) persistContacts(list).catch(() => {});
  }

  return list.filter((item) => item && typeof item === 'object');
}

/** 全量写回。失败时降级到 localStorage 并返回实际写入位置。 */
export async function persistContacts(list) {
  if (!fallbackToLS) {
    try {
      await idbRequest('readwrite', (store) => store.put(list, RECORD_KEY));
      return 'IndexedDB';
    } catch {
      fallbackToLS = true;
    }
  }
  if (!writeLS(list)) throw new Error('本地存储空间不足，写入失败');
  return 'localStorage';
}

/** 导出为可读 JSON（剔除派生字段，保留可移植的最小数据集）。 */
export function serialize(list) {
  const contacts = list.map(({ sortKey, letter, idx, ...rest }) => rest);
  return JSON.stringify({
    app: 'postcard-book',
    version: 1,
    exportedAt: new Date().toISOString(),
    count: contacts.length,
    contacts,
  }, null, 2);
}

const FIELDS = ['name', 'phone', 'zip', 'address', 'note'];

/** 解析导入文件，兼容「带包装的导出格式」与「纯数组」。 */
export function parseImport(text) {
  const data = JSON.parse(text);
  const raw = Array.isArray(data) ? data : data && data.contacts;
  if (!Array.isArray(raw)) throw new Error('文件格式不正确，未找到联系人列表');

  const seen = new Set();
  const now = Date.now();
  const list = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name ?? '').trim();
    if (!name) continue;

    const contact = { id: String(item.id || newId()), createdAt: Number(item.createdAt) || now, updatedAt: Number(item.updatedAt) || now };
    for (const key of FIELDS) contact[key] = String(item[key] ?? '').trim();
    contact.tags = Array.isArray(item.tags) ? [...new Set(item.tags.map(String).filter(Boolean))] : [];

    if (seen.has(contact.id)) continue;
    seen.add(contact.id);
    list.push(contact);
  }

  if (!list.length) throw new Error('文件中没有有效的联系人');
  return list;
}

export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}
