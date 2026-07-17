import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DB_ROOT = path.join(process.env.LOCALAPPDATA || process.cwd(), 'hermes', 'memories');
const DB_PATHS = {
  flash: path.join(DB_ROOT, 'flash.db'),
  timber: path.join(DB_ROOT, 'timber.db'),
  furnace: path.join(DB_ROOT, 'furnace.db'),
  archive: path.join(DB_ROOT, 'archive.db')
};
const dbCache = {};

function cleanBindValue(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (Array.isArray(val)) return val.join(',');
  if (!isNaN(Number(val))) return Number(val);
  return String(val);
}

function initAllDB() {
  if (!fs.existsSync(DB_ROOT)) fs.mkdirSync(DB_ROOT, { recursive: true });
  const createSql = `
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

  for (const [layer, dbPath] of Object.entries(DB_PATHS)) {
    try {
      const db = new Database(dbPath);
      db.exec(createSql);
      dbCache[layer] = db;
      console.error(`[FIRMMEM INIT] 成功初始化层:${layer}`);
    } catch (err) {
      console.error(`[FIRMMEM INIT FAILED] ${layer}`, err.message);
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
  const params = [
    cleanBindValue(fact_text),
    cleanBindValue(summary),
    cleanBindValue(tags),
    cleanBindValue(namespace),
    cleanBindValue(is_locked),
    cleanBindValue(created_round),
    cleanBindValue(magnitude),
    cleanBindValue(stability),
    cleanBindValue(risk_score)
  ];
  const stmt = db.prepare(`
    INSERT INTO memory_facts
    (fact_text, summary, tags, namespace, is_locked, created_round, frequency, magnitude, stability, risk_score, current_score)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0)
  `);
  stmt.run(...params);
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
      rows = stmt.all(cleanBindValue(namespace));
    } else {
      const stmt = db.prepare(`SELECT * FROM memory_facts WHERE fact_text LIKE '%${safeKey}%'`);
      rows = stmt.all();
    }
    allRecords.push(...rows);
  }

  const updateStmtMap = {};
  hotLayers.forEach(l => {
    const db = getDB(l);
    updateStmtMap[l] = db.prepare(`UPDATE memory_facts SET frequency = frequency + 1 WHERE id = ?`);
  });
  allRecords.forEach(item => {
    const targetLayer = hotLayers.find(l => {
      const db = getDB(l);
      const check = db.prepare(`SELECT id FROM memory_facts WHERE id = ? LIMIT 1`);
      return check.get(item.id) != null;
    });
    if (targetLayer) updateStmtMap[targetLayer].run(item.id);
  });

  const scored = allRecords.map(r => ({ ...r, score: calcSingleFrmScore(r, weights, session_round) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function decayAllRecency(sessionRound, decayRate = 0.08) {
  const res = {};
  for (const layer of ['flash', 'timber']) {
    const db = getDB(layer);
    db.exec(`UPDATE memory_facts SET created_round = created_round - 1 WHERE is_locked = 0`);
    const countStmt = db.prepare(`SELECT COUNT(*) as c FROM memory_facts`);
    const cnt = countStmt.get();
    res[layer] = cnt.c;
  }
  return res;
}

export function archiveLowScoreFacts(threshold, sessionRound, weights) {
  const archiveDB = getDB('archive');
  let moveCount = 0;
  for (const layer of ['flash', 'timber']) {
    const db = getDB(layer);
    const selectStmt = db.prepare(`SELECT * FROM memory_facts WHERE is_locked = 0`);
    const all = selectStmt.all();
    const toArchive = all.filter(item => calcSingleFrmScore(item, weights, sessionRound) < threshold);
    const insertStmt = archiveDB.prepare(`
      INSERT INTO memory_facts 
      (id,fact_text,summary,tags,namespace,is_locked,created_round,frequency,magnitude,stability,risk_score,current_score,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const delStmt = db.prepare(`DELETE FROM memory_facts WHERE id = ?`);
    for (const row of toArchive) {
      const vals = [
        row.id, row.fact_text, row.summary, row.tags, row.namespace, row.is_locked,
        row.created_round, row.frequency, row.magnitude, row.stability,
        row.risk_score, row.current_score, row.created_at, row.updated_at
      ].map(v => cleanBindValue(v));
      // 归档前清除archive库中相同ID的记录，避免UNIQUE冲突
      const delRepeat = archiveDB.prepare(`DELETE FROM memory_facts WHERE id = ?`);
      delRepeat.run(row.id);
      insertStmt.run(...vals);
      delStmt.run(row.id);
      moveCount += 1;
    }
  }
  return { moved: moveCount };
}

export function getProjectionData() {
  const points = [];
  const hotLayers = ['furnace', 'timber', 'flash'];
  for (const layer of hotLayers) {
    const db = getDB(layer);
    const stmt = db.prepare(`SELECT id, created_round, magnitude FROM memory_facts`);
    const rows = stmt.all();
    rows.forEach(r => points.push({ x: r.created_round, y: r.magnitude, layer, id: r.id }));
  }
  return points;
}

// searchMemory：委托frmRecallTop执行检索，剥离score字段后返回
// 兼容两种调用方式：searchMemory(keyword, namespace) 或 searchMemory({keyword, namespace})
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
// 兼容两种调用方式：readRecentMemory(namespace, limit) 或 readRecentMemory({namespace, limit})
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
  stmt.run(...vals);
  return { success: true };
}

export function deleteMemory(id) {
  const db = getDB('timber');
  const stmt = db.prepare(`DELETE FROM memory_facts WHERE id = ?`);
  const result = stmt.run(cleanBindValue(id));
  return { success: true, deleted_rows: result.changes };
}

initAllDB();

process.on('exit', () => {
  Object.values(dbCache).forEach(db => db.close());
});
