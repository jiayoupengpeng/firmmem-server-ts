import { fileURLToPath } from 'url';
import { dirname } from 'path';
import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

let __dirname = '.';
try {
  __dirname = dirname(fileURLToPath(import.meta.url));
} catch {
  // CJS fallback
  __dirname = typeof __dirname_cjs !== 'undefined' ? __dirname_cjs : '.';
}

/** Cross-platform data root: Windows → %LOCALAPPDATA%, Linux/macOS → $XDG_DATA_HOME or ~/.local/share */
function getDataRoot() {
  if (process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'hermes', 'memories');
  }
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg) {
    return path.join(xdg, 'hermes', 'memories');
  }
  return path.join(os.homedir(), '.local', 'share', 'hermes', 'memories');
}

const DB_ROOT = getDataRoot();
const DB_PATHS = {
  flash: path.join(DB_ROOT, 'flash.db'),
  timber: path.join(DB_ROOT, 'timber.db'),
  furnace: path.join(DB_ROOT, 'furnace.db'),
  archive: path.join(DB_ROOT, 'archive.db')
};
const dbCache = {};
let SQL = null;
let initPromise = null;

const CREATE_SQL = `
CREATE TABLE IF NOT EXISTS memory_facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact_text TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags TEXT,
  namespace TEXT DEFAULT 'default',
  is_locked INTEGER DEFAULT 0,
  created_round INTEGER NOT NULL,
  frequency INTEGER DEFAULT 1,
  magnitude REAL NOT NULL,
  stability INTEGER DEFAULT 0,
  risk_score REAL DEFAULT 0,
  current_score REAL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_namespace ON memory_facts(namespace);
CREATE INDEX IF NOT EXISTS idx_round ON memory_facts(created_round);
CREATE INDEX IF NOT EXISTS idx_score ON memory_facts(current_score);
`;

function cleanBindValue(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (Array.isArray(val)) return val.join(',');
  if (!isNaN(Number(val))) return Number(val);
  return String(val);
}

// sql.js helpers: get all rows as objects from a prepared statement
function stmtAll(stmt) {
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function stmtGet(stmt) {
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return row;
}

// Save database to disk
function saveDB(layer) {
  const db = dbCache[layer];
  if (!db) return;
  const p = DB_PATHS[layer];
  if (!p) return;
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(p, Buffer.from(db.export()));
}

// Load or create a database for the given layer
function loadDB(layer, dbPath) {
  let db;
  if (fs.existsSync(dbPath)) {
    const buf = fs.readFileSync(dbPath);
    db = new SQL.Database(buf);
    console.error(`[sqLITE INIT] 加载层:${layer}`);
  } else {
    db = new SQL.Database();
    console.error(`[sqLITE INIT] 新建层:${layer}`);
  }
  db.run(CREATE_SQL);
  dbCache[layer] = db;
}

// 【最终稳定版】EXE打包专用 WASM 加载（无视启动工作目录）
async function initAllDB() {
  if (!fs.existsSync(DB_ROOT)) fs.mkdirSync(DB_ROOT, { recursive: true });
  // 固定读取 EXE 自身目录的 wasm，彻底解决 Hermes cwd 偏移报错
  const exeDir = path.dirname(process.execPath);
  const wasmCandidates = [
    path.join(exeDir, 'sql-wasm.wasm'),
    path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
    path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
  ];
  let wasmBuf = null;
  for (const wasmPath of wasmCandidates) {
    try {
      wasmBuf = fs.readFileSync(wasmPath);
      if (wasmBuf) break;
    } catch { /* try next */ }
  }
  if (!wasmBuf) {
    console.error('[WASM LOAD FAILED] sql-wasm.wasm not found in any known path');
    process.exit(1);
  }
  SQL = await initSqlJs({ wasmBinary: wasmBuf });

  for (const [layer, dbPath] of Object.entries(DB_PATHS)) {
    try {
      loadDB(layer, dbPath);
    } catch (err) {
      console.error(`[sqLITE INIT FAILED] ${layer}`, err.message);
      process.exit(1);
    }
  }
}

function getDB(layer = 'timber') {
  const targetLayer = DB_PATHS[layer] ? layer : 'timber';
  const db = dbCache[targetLayer];
  if (!db) throw new Error(`数据库层 ${targetLayer} 未初始化`);
  return db;
}

export function calcSingleFrmScore(record, weights, nowRound) {
  const { w_r, w_f, w_m, w_rel, w_s, w_risk } = weights;
  const recency = Math.max(0, 1 - ((nowRound - record.created_round) * 0.08));
  const tagArr = (record.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const relScore = tagArr.length * 0.5;
  let score = w_r * recency + w_f * record.frequency + w_m * record.magnitude + w_rel * relScore + w_s * record.stability;
  score -= w_risk * record.risk_score;
  return parseFloat(score.toFixed(2));
}

export function writeCoreFact(args, layer = 'flash') {
  const db = getDB(layer);
  const { fact_text, summary, tags, namespace = 'default', is_locked = false, created_round, magnitude, stability, risk_score } = args;
  const sql = `INSERT INTO memory_facts (fact_text, summary, tags, namespace, is_locked, created_round, frequency, magnitude, stability, risk_score, current_score)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0)`;
  db.run(sql, [
    cleanBindValue(fact_text), cleanBindValue(summary), cleanBindValue(tags),
    cleanBindValue(namespace), cleanBindValue(is_locked), cleanBindValue(created_round),
    cleanBindValue(magnitude), cleanBindValue(stability), cleanBindValue(risk_score)
  ]);
  saveDB(layer);
  return { success: true };
}

export function frmRecallTop(args, weights) {
  const { keyword, session_round, limit = 10, namespace } = args;
  const allRecords = [];
  const hotLayers = ['furnace', 'timber', 'flash'];
  const safeKey = cleanBindValue(keyword).replace(/'/g, "''");

  for (const layer of hotLayers) {
    const db = getDB(layer);
    let rows;
    if (namespace && namespace.trim() !== '') {
      const stmt = db.prepare(`SELECT * FROM memory_facts WHERE namespace = ? AND fact_text LIKE '%${safeKey}%'`);
      stmt.bind([cleanBindValue(namespace)]);
      rows = stmtAll(stmt);
    } else {
      const stmt = db.prepare(`SELECT * FROM memory_facts WHERE fact_text LIKE '%${safeKey}%'`);
      rows = stmtAll(stmt);
    }
    allRecords.push(...rows);
  }

  // 召回自动增加频次
  for (const layer of hotLayers) {
    const db = getDB(layer);
    for (const item of allRecords) {
      const stmt = db.prepare(`UPDATE memory_facts SET frequency = frequency + 1 WHERE id = ?`);
      stmt.run([cleanBindValue(item.id)]);
      stmt.free();
    }
    saveDB(layer);
  }

  const scored = allRecords.map(r => ({ ...r, score: calcSingleFrmScore(r, weights, session_round) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function decayAllRecency(sessionRound, decayRate = 0.08) {
  const res = {};
  for (const layer of ['flash', 'timber']) {
    const db = getDB(layer);
    db.run(`UPDATE memory_facts SET created_round = created_round - 1 WHERE is_locked = 0`);
    const stmt = db.prepare(`SELECT COUNT(*) as c FROM memory_facts`);
    const cnt = stmtGet(stmt);
    res[layer] = cnt.c;
    saveDB(layer);
  }
  return res;
}

// 【终极升级版】完整归档统计报告、分层明细、去重防冲突、日志输出
export function archiveLowScoreFacts(threshold, sessionRound, weights) {
  const archiveDB = getDB('archive');
  const report = {
    threshold,
    sessionRound,
    totalScanned: 0,
    totalMoved: 0,
    layers: {
      flash: { scanned: 0, moved: 0 },
      timber: { scanned: 0, moved: 0 }
    },
    movedList: []
  };

  for (const layer of ['flash', 'timber']) {
    const db = getDB(layer);
    const stmt = db.prepare(`SELECT * FROM memory_facts WHERE is_locked = 0`);
    const all = stmtAll(stmt);

    report.layers[layer].scanned = all.length;
    report.totalScanned += all.length;

    const toArchive = all.filter(item => {
      const score = calcSingleFrmScore(item, weights, sessionRound);
      return score < threshold;
    });

    for (const row of toArchive) {
      // 去重：避免归档主键冲突
      const delRepeat = archiveDB.prepare(`DELETE FROM memory_facts WHERE id = ?`);
      delRepeat.run([cleanBindValue(row.id)]);
      delRepeat.free();

      // 写入归档库
      const insertSql = `INSERT INTO memory_facts (id,fact_text,summary,tags,namespace,is_locked,created_round,frequency,magnitude,stability,risk_score,current_score,created_at,updated_at)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
      const vals = [
        row.id, row.fact_text, row.summary, row.tags, row.namespace, row.is_locked,
        row.created_round, row.frequency, row.magnitude, row.stability,
        row.risk_score, row.current_score, row.created_at, row.updated_at
      ].map(v => cleanBindValue(v));
      archiveDB.run(insertSql, vals);

      // 删除原库数据
      const delStmt = db.prepare(`DELETE FROM memory_facts WHERE id = ?`);
      delStmt.run([cleanBindValue(row.id)]);
      delStmt.free();

      report.layers[layer].moved += 1;
      report.totalMoved += 1;
      report.movedList.push({
        id: row.id,
        layer,
        namespace: row.namespace,
        preview: row.fact_text.slice(0, 60)
      });
    }

    saveDB(layer);
  }

  saveDB('archive');
  console.log(`[ARCHIVE 归档完成] 扫描:${report.totalScanned} 条 | 迁移:${report.totalMoved} 条`);
  return report;
}

export function getProjectionData() {
  const points = [];
  const hotLayers = ['furnace', 'timber', 'flash'];
  for (const layer of hotLayers) {
    const db = getDB(layer);
    const stmt = db.prepare(`SELECT id, created_round, magnitude FROM memory_facts`);
    const rows = stmtAll(stmt);
    rows.forEach(r => points.push({ x: r.created_round, y: r.magnitude, layer, id: r.id }));
  }
  return points;
}

// searchMemory：委托frmRecallTop执行检索，剥离score字段后返回
export function searchMemory(keyword, namespace) {
  if (typeof keyword === 'object' && keyword !== null) {
    namespace = keyword.namespace ?? namespace;
    keyword = keyword.keyword ?? '';
  }
  const weights = { w_r: 0.5, w_f: 0.5, w_m: 1.0, w_rel: 0.3, w_s: 0.3, w_risk: 0 };
  const ns = (namespace && namespace.trim() !== '') ? namespace : '';
  const args = { keyword, session_round: Date.now(), limit: 20, namespace: ns };
  const results = frmRecallTop(args, weights);
  return results.map(({ score, ...rest }) => rest);
}

// readRecentMemory：委托frmRecallTop检索，keyword传通配符'%'匹配所有记录，剥离score字段
export function readRecentMemory(namespace = 'default', limit = 10) {
  if (typeof namespace === 'object' && namespace !== null) {
    limit = namespace.limit ?? limit;
    namespace = namespace.namespace ?? 'default';
  }
  const weights = { w_r: 1.0, w_f: 0.3, w_m: 0.5, w_rel: 0.2, w_s: 0.2, w_risk: 0 };
  const args = { keyword: '%', session_round: Date.now(), limit, namespace };
  const results = frmRecallTop(args, weights);
  return results.map(({ score, ...rest }) => rest);
}

export function updateMemory(id, updateObj) {
  const db = getDB('timber');
  const keys = Object.keys(updateObj);
  const sets = keys.map(k => `${k}=?`).join(',');
  const vals = keys.map(k => cleanBindValue(updateObj[k]));
  vals.push(cleanBindValue(id));
  const stmt = db.prepare(`UPDATE memory_facts SET ${sets} WHERE id=?`);
  stmt.run(vals);
  stmt.free();
  saveDB('timber');
  return { success: true };
}

export function deleteMemory(id) {
  const db = getDB('timber');
  const stmt = db.prepare(`DELETE FROM memory_facts WHERE id = ?`);
  stmt.run([cleanBindValue(id)]);
  stmt.free();
  saveDB('timber');
  return { success: true, deleted_rows: db.getRowsModified() };
}

export async function ensureInit() {
  if (!initPromise) initPromise = initAllDB();
  return initPromise;
}
ensureInit().catch(e => { console.error('[sqLITE] init error:', e.message); process.exit(1); });

process.on('exit', () => {
  for (const layer of Object.keys(dbCache)) {
    saveDB(layer);
    dbCache[layer].close();
  }
});
