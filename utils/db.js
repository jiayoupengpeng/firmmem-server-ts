/**
 * FirmMem 数据库层 — 三层错误架构重构版
 *
 * 错误层级：
 *   Level 1: 参数校验 — 前置拦截
 *   Level 2: SQL 执行 — 分类标记
 *   Level 3: 资源回收 — 健康状态
 */
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  ERR, success, fail, paramError, execError, resourceError,
  checkRequired, checkType, checkInteger, checkArray,
  getHealth, markHealthy, markUnhealthy,
} from './errors.js';

let __dirname = '.';
try {
  __dirname = dirname(fileURLToPath(import.meta.url));
} catch {
  __dirname = typeof __dirname_cjs !== 'undefined' ? __dirname_cjs : '.';
}

// ── 数据目录 ──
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
  flash:   path.join(DB_ROOT, 'flash.db'),
  timber:  path.join(DB_ROOT, 'timber.db'),
  furnace: path.join(DB_ROOT, 'furnace.db'),
  archive: path.join(DB_ROOT, 'archive.db'),
  process: path.join(DB_ROOT, 'process.db'),   // 新增：工序/流水线/任务存储
};

let SQL = null;          // sql.js 实例（单例）
let initialized = false;

// ── DB 实例缓存 ──
const dbCache = {};
const dbInitStatus = {};  // { layer: { ok, error } }

// ── 通用 SQL 包装器（三级错误核心） ──

/**
 * Level 1: 参数校验
 * 校验 layer/table 等基本参数
 */
function validateLayer(layer) {
  if (!layer) return paramError(ERR.PARAM_MISSING, 'layer', 'required');
  if (!DB_PATHS[layer]) return paramError(ERR.PARAM_INVALID, 'layer', `unknown layer: ${layer}`);
  return null;
}

/**
 * Level 2: 带错误分类的 SQL 执行
 * @param {object} db - sql.js 数据库实例
 * @param {string} sql - SQL 语句
 * @param {Array} params - 参数
 * @param {string} opLabel - 操作标签（用于错误报告）
 */
function execSQL(db, sql, params = [], opLabel = 'sql') {
  try {
    const stmt = db.prepare(sql);
    if (params.length > 0) stmt.bind(params);
    stmt.step();
    stmt.free();
    return null; // 无错误
  } catch (e) {
    const msg = e.message || '';
    if (msg.includes('UNIQUE constraint') || msg.includes('UNIQUE')) {
      return execError(ERR.DB_UNIQUE_VIOLATION, opLabel, msg);
    }
    if (msg.includes('not found') || msg.includes('no such table')) {
      return execError(ERR.DB_NOT_FOUND, opLabel, msg);
    }
    return execError(ERR.DB_WRITE_FAIL, opLabel, msg);
  }
}

/**
 * Level 2: 带错误分类的 SQL 查询
 */
function querySQL(db, sql, params = [], opLabel = 'query') {
  try {
    const stmt = db.prepare(sql);
    if (params.length > 0) stmt.bind(params);
    const results = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject());
    }
    stmt.free();
    return { err: null, rows: results };
  } catch (e) {
    return { err: execError(ERR.DB_QUERY_FAIL, opLabel, e.message), rows: [] };
  }
}

/**
 * Level 3: 带健康标记的数据库打开
 */
function openDB(layer, dbPath) {
  try {
    if (fs.existsSync(dbPath)) {
      const buf = fs.readFileSync(dbPath);
      const db = new SQL.Database(buf);
      dbInitStatus[layer] = { ok: true };
      return { err: null, db };
    }
    // 新建库
    const db = new SQL.Database();
    dbInitStatus[layer] = { ok: true };
    return { err: null, db };
  } catch (e) {
    const errResp = resourceError(ERR.DB_OPEN_FAIL, `layer=${layer}, path=${dbPath}, error=${e.message}`);
    dbInitStatus[layer] = { ok: false, error: e.message };
    return { err: errResp, db: null };
  }
}

// ── 缓存管理 ──

function getDB(layer) {
  const err = validateLayer(layer);
  if (err) return { err, db: null };

  if (dbCache[layer]) {
    // Level 3: 检查健康状态
    try {
      dbCache[layer].exec('SELECT 1');
      return { err: null, db: dbCache[layer] };
    } catch {
      // DB 可能损坏，重新加载
      delete dbCache[layer];
    }
  }

  const p = DB_PATHS[layer];
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const { err: openErr, db } = openDB(layer, p);
  if (db) {
    // 启用 WAL 模式
    try { db.exec('PRAGMA journal_mode=WAL;'); } catch {}
    dbCache[layer] = db;
  }
  return { err, db };
}

function closeDB(layer) {
  try {
    if (dbCache[layer]) {
      dbCache[layer].close();
      delete dbCache[layer];
    }
  } catch (e) {
    return resourceError(ERR.RESOURCE_EXHAUSTED, `close ${layer}: ${e.message}`);
  }
  return null;
}

// ── 初始化 ──

async function initAllDB() {
  if (!fs.existsSync(DB_ROOT)) fs.mkdirSync(DB_ROOT, { recursive: true });

  // WASM 加载（三级：多路径回退）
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
    const err = resourceError(ERR.WASM_LOAD_FAIL, 'searched: ' + wasmCandidates.join(', '));
    markUnhealthy(err);
    console.error('[DB INIT]', JSON.stringify(err));
    process.exit(1);
  }
  SQL = await initSqlJs({ wasmBinary: wasmBuf });

  // 加载四库
  for (const [layer, dbPath] of Object.entries(DB_PATHS)) {
    try {
      const { err, db } = openDB(layer, dbPath);  // Level 3 打开
      if (err) {
        console.error(`[DB INIT FAILED] ${layer}`, err);
        continue;
      }
      dbCache[layer] = db;
      // 自动建表：记忆层
      if (layer !== 'process') {
        initMemoryTables(db, layer);
      }
      // 自动建表：process 库
      if (layer === 'process') {
        initProcessTables(db);
      }
      console.error(`[DB INIT OK] ${layer}`);
    } catch (e) {
      console.error(`[DB INIT CRITICAL] ${layer}`, e.message);
    }
  }
  markHealthy();
  initialized = true;
}

// ── Process 库建表 ──

function initProcessTables(db) {
  const schema = `
    CREATE TABLE IF NOT EXISTS process_spec (
      process_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      aliases TEXT DEFAULT '[]',
      category TEXT DEFAULT '',
      pre_process TEXT DEFAULT '[]',
      next_process TEXT DEFAULT '[]',
      input_schema TEXT DEFAULT '{}',
      output_schema TEXT DEFAULT '{}',
      bind_tools TEXT DEFAULT '[]',
      gate_rules TEXT DEFAULT '[]',
      retry_max INTEGER DEFAULT 3,
      priority INTEGER DEFAULT 5,
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_process_category ON process_spec(category);
    CREATE INDEX IF NOT EXISTS idx_process_status ON process_spec(status);

    CREATE TABLE IF NOT EXISTS pipeline_tpl (
      tpl_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      nodes TEXT DEFAULT '[]',         -- JSON: [{process_id, depends_on:[]}]
      edges TEXT DEFAULT '[]',         -- JSON: [{from, to}]
      tags TEXT DEFAULT '[]',
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_runtime (
      task_id TEXT PRIMARY KEY,
      pipeline_id TEXT,
      status TEXT DEFAULT 'pending',   -- pending/running/completed/failed
      current_node TEXT DEFAULT '',
      completed_nodes TEXT DEFAULT '[]',
      failed_nodes TEXT DEFAULT '[]',
      context TEXT DEFAULT '{}',        -- JSON: 黑板中间结果
      result TEXT DEFAULT '{}',         -- JSON: 最终输出
      error TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_status ON task_runtime(status);
  `;
  try {
    db.exec(schema);
  } catch (e) {
    console.error('[PROCESS DB INIT FAILED]', e.message);
  }
}

// ── 记忆层建表 ──
function initMemoryTables(db, layer) {
  try {
    const tableName = layer === 'archive' ? 'memories' : 'memories';
    db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fact_text TEXT NOT NULL,
        summary TEXT DEFAULT '',
        tags TEXT DEFAULT '',
        namespace TEXT DEFAULT '',
        is_locked INTEGER DEFAULT 0,
        stability INTEGER DEFAULT 0,
        magnitude REAL DEFAULT 1.0,
        risk_score REAL DEFAULT 0,
        frequency INTEGER DEFAULT 0,
        created_round INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_memories_namespace ON memories(namespace);
      CREATE INDEX IF NOT EXISTS idx_memories_round ON memories(created_round);
    `);
  } catch (e) {
    console.error(`[MEMORY TABLES INIT FAILED] ${layer}`, e.message);
  }
}

// ── 记忆层独立操作（保持原有签名兼容） ──

function loadDB(layer) {
  const { err, db } = getDB(layer);
  if (err) {
    console.error(`[DB LOAD FAILED] ${layer}`, JSON.stringify(err));
    return null;
  }
  return db;
}

function getInitStatus() {
  return { initialized, dbInitStatus, health: getHealth() };
}

// ── 导出 ──
export {
  getDB, closeDB, initAllDB, loadDB, getInitStatus,
  execSQL, querySQL, initProcessTables,
  DB_ROOT, DB_PATHS, initialized,
};
