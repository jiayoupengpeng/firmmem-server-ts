/**
 * FirmMem MCP 工具层 — 统一响应格式重构版
 *
 * 所有暴露给 MCP 客户端的 handler 统一使用：
 *   成功 → { code: 20000, data, metadata? }
 *   失败 → { code, message, error_type, detail }
 */
import { getDB, execSQL, querySQL } from '../utils/db.js';
import {
  ERR, success, fail, paramError, execError, resourceError,
  checkRequired, checkType, checkInteger, checkArray,
} from '../utils/errors.js';

// ═══════════════════════════════════════
//  write_core_fact
// ═══════════════════════════════════════
export function handleWriteCoreFact(args) {
  // Level 1: 参数校验
  const missingFact = checkRequired(args.fact_text, 'fact_text');
  if (missingFact) return missingFact;
  const missingSummary = checkRequired(args.summary, 'summary');
  if (missingSummary) return missingSummary;
  const missingTags = checkRequired(args.tags, 'tags');
  if (missingTags) return missingTags;
  const missingRound = checkRequired(args.created_round, 'created_round');
  if (missingRound) return missingRound;

  const layer = args.layer || 'flash';
  const namespace = args.namespace || '';
  const isLocked = args.is_locked ? 1 : 0;
  const stability = args.stability ?? 0;
  const magnitude = args.magnitude ?? 1.0;
  const riskScore = args.risk_score ?? 0;
  const round = args.created_round;

  // Level 2: 取 DB + 执行 SQL
  const { err: dbErr, db } = getDB(layer);
  if (dbErr) return dbErr;  // 可能已是 Level 3 错误

  const sql = `INSERT INTO memories (fact_text, summary, tags, namespace, is_locked, stability, magnitude, risk_score, created_round)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const sqlErr = execSQL(db, sql, [args.fact_text, args.summary, args.tags, namespace, isLocked, stability, magnitude, riskScore, round], 'write_core_fact');
  if (sqlErr) return sqlErr;

  return success({ id: db.getMemoryId?.() || Date.now() });
}

// ═══════════════════════════════════════
//  frm_recall_top
// ═══════════════════════════════════════
export function handleFrmRecallTop(args) {
  const missingKw = checkRequired(args.keyword, 'keyword');
  if (missingKw) return missingKw;

  const layer = 'timber';  // 默认从 timber 层召回
  const limit = args.limit || 3;
  const namespace = args.namespace || '';

  const { err: dbErr, db } = getDB(layer);
  if (dbErr) return dbErr;

  // 基于 keyword 做 LIKE 召回 + FRM 加权排序
  const likePattern = `%${args.keyword}%`;
  const sql = `SELECT *, (COALESCE(magnitude,1.0)*? + COALESCE(stability,0)*? - COALESCE(risk_score,0)*?) AS score
               FROM memories
               WHERE (fact_text LIKE ? OR summary LIKE ? OR tags LIKE ?)
                 AND (namespace = ? OR (? = '' AND namespace = ''))
               ORDER BY score DESC
               LIMIT ?`;
  const params = [
    args.w_m || 1.0, args.w_s || 0.3, args.w_risk || 0,
    likePattern, likePattern, likePattern,
    namespace, namespace,
    limit,
  ];
  const { err: qErr, rows } = querySQL(db, sql, params, 'frm_recall_top');
  if (qErr) return qErr;

  const results = rows.map(r => ({
    id: r.id,
    fact_text: r.fact_text,
    summary: r.summary,
    tags: r.tags,
    namespace: r.namespace,
    score: r.score,
    magnitude: r.magnitude,
    stability: r.stability,
    risk_score: r.risk_score,
    layer,
  }));

  return success(results, { total: results.length, keyword: args.keyword, layer });
}

// ═══════════════════════════════════════
//  search_memory（纯文本模糊检索，调试用）
// ═══════════════════════════════════════
export function handleSearchMemory(args) {
  const missingKw = checkRequired(args.keyword, 'keyword');
  if (missingKw) return missingKw;

  const namespace = args.namespace || '';
  const results = [];

  for (const layer of ['flash', 'timber', 'furnace', 'archive']) {
    const { err: dbErr, db } = getDB(layer);
    if (dbErr || !db) continue;

    const likePattern = `%${args.keyword}%`;
    const { rows } = querySQL(db,
      `SELECT id, fact_text, summary, tags, namespace FROM memories
       WHERE fact_text LIKE ? OR summary LIKE ?
         AND (namespace = ? OR (? = '' AND namespace = ''))
       LIMIT 10`,
      [likePattern, likePattern, namespace, namespace],
      `search_memory:${layer}`
    );
    rows.forEach(r => results.push({ ...r, layer }));
  }

  return success(results, { total: results.length, keyword: args.keyword });
}

// ═══════════════════════════════════════
//  read_recent_memory
// ═══════════════════════════════════════
export function handleReadRecentMemory(args) {
  const limit = args.limit || 10;
  const namespace = args.namespace || '';
  const results = [];

  for (const layer of ['flash', 'timber']) {
    const { err: dbErr, db } = getDB(layer);
    if (dbErr || !db) continue;

    const nsClause = namespace ? 'AND namespace = ?' : '';
    const { rows } = querySQL(db,
      `SELECT id, fact_text, summary, tags, namespace, stability, magnitude, risk_score
       FROM memories WHERE 1=1 ${nsClause}
       ORDER BY id DESC LIMIT ?`,
      namespace ? [namespace, limit] : [limit],
      `read_recent:${layer}`
    );
    rows.forEach(r => results.push({ ...r, layer }));
  }

  return success(results, { total: results.length });
}

// ═══════════════════════════════════════
//  update_memory
// ═══════════════════════════════════════
export function handleUpdateMemory(args) {
  const missingId = checkRequired(args.id, 'id');
  if (missingId) return missingId;

  const updates = [];
  const params = [];
  for (const field of ['fact_text', 'summary', 'tags', 'namespace']) {
    if (args[field] !== undefined) {
      updates.push(`${field}=?`);
      params.push(args[field]);
    }
  }
  if (args.is_locked !== undefined) {
    updates.push('is_locked=?');
    params.push(args.is_locked ? 1 : 0);
  }
  if (updates.length === 0) {
    return paramError(ERR.PARAM_MISSING, 'updates', 'no fields to update');
  }

  // 搜索所有层
  for (const layer of ['flash', 'timber', 'furnace', 'archive']) {
    const { err: dbErr, db } = getDB(layer);
    if (dbErr || !db) continue;

    const sql = `UPDATE memories SET ${updates.join(', ')}, updated_at=datetime('now') WHERE id=?`;
    params.push(args.id);
    const sqlErr = execSQL(db, sql, params, `update_memory:${layer}`);
    if (!sqlErr) return success({ id: args.id, layer });
  }
  return fail(ERR.DB_NOT_FOUND, `id: ${args.id}`);
}

// ═══════════════════════════════════════
//  delete_memory
// ═══════════════════════════════════════
export function handleDeleteMemory(args) {
  const missingId = checkRequired(args.id, 'id');
  if (missingId) return missingId;

  for (const layer of ['flash', 'timber', 'furnace', 'archive']) {
    const { err: dbErr, db } = getDB(layer);
    if (dbErr || !db) continue;

    const sqlErr = execSQL(db, 'DELETE FROM memories WHERE id=?', [args.id], `delete_memory:${layer}`);
    if (!sqlErr) return success({ id: args.id, deleted: true });
  }
  return fail(ERR.DB_NOT_FOUND, `id: ${args.id}`);
}

// ═══════════════════════════════════════
//  memory_decay_all
// ═══════════════════════════════════════
export function handleMemoryDecayAll(args) {
  const decayRate = args.decay_rate ?? 0.08;
  const round = args.session_round;
  if (round === undefined) {
    return paramError(ERR.PARAM_MISSING, 'session_round', 'required');
  }

  const layer = 'timber';
  const { err: dbErr, db } = getDB(layer);
  if (dbErr) return dbErr;

  const sqlErr = execSQL(db,
    `UPDATE memories SET magnitude = ROUND(magnitude * (1.0 - ?), 4) WHERE is_locked = 0 AND magnitude > 0`,
    [decayRate], 'memory_decay_all'
  );
  if (sqlErr) return sqlErr;

  return success({ decay_rate: decayRate, session_round: round, layer });
}

// ═══════════════════════════════════════
//  archive_low_score_memory
// ═══════════════════════════════════════
export function handleArchiveLowScoreMemory(args) {
  const threshold = args.threshold ?? 25;
  const round = args.session_round;
  if (round === undefined) {
    return paramError(ERR.PARAM_MISSING, 'session_round', 'required');
  }

  const srcLayer = 'flash';
  const dstLayer = 'archive';

  const { err: srcErr, db: srcDb } = getDB(srcLayer);
  if (srcErr) return srcErr;
  const { err: dstErr, db: dstDb } = getDB(dstLayer);
  if (dstErr) return dstErr;

  const w = { w_r: args.w_r ?? 0.5, w_f: args.w_f ?? 0.5, w_m: args.w_m ?? 1.0, w_rel: args.w_rel ?? 0.3, w_s: args.w_s ?? 0.3, w_risk: args.w_risk ?? 0 };

  // 查出低分记录
  const { rows } = querySQL(srcDb,
    `SELECT id, fact_text, summary, tags, namespace, is_locked, stability, magnitude, risk_score, created_round, frequency
     FROM memories WHERE is_locked = 0 ORDER BY id`, [], 'archive_scan'
  );

  let moved = 0;
  for (const row of rows) {
    const score = (row.magnitude || 1.0) * w.w_m + (row.stability || 0) * w.w_s - (row.risk_score || 0) * w.w_risk;
    if (score >= threshold) continue;

    const insErr = execSQL(dstDb,
      `INSERT INTO memories (fact_text, summary, tags, namespace, is_locked, stability, magnitude, risk_score, created_round, frequency)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [row.fact_text, row.summary, row.tags, row.namespace || '', row.is_locked || 0,
       row.stability || 0, row.magnitude || 1.0, row.risk_score || 0, row.created_round || 0, row.frequency || 0],
      'archive_insert'
    );
    if (insErr) continue;

    execSQL(srcDb, 'DELETE FROM memories WHERE id=?', [row.id], 'archive_delete_src');
    moved++;
  }

  return success({
    threshold, session_round: round, total_scanned: rows.length, total_moved: moved,
  });
}

// ═══════════════════════════════════════
//  get_memory_projection
// ═══════════════════════════════════════
export function handleGetMemoryProjection() {
  const projection = {};
  for (const layer of ['flash', 'timber', 'furnace', 'archive']) {
    const { err: dbErr, db } = getDB(layer);
    if (dbErr || !db) continue;

    const { rows } = querySQL(db,
      `SELECT id, COALESCE(created_round,0) AS recency, COALESCE(magnitude,1.0) AS magnitude
       FROM memories ORDER BY id`, [], `projection:${layer}`
    );
    projection[layer] = rows;
  }
  return success(projection);
}

// ═══════════════════════════════════════
//  frm_recall_id（按ID精确召回单条）
// ═══════════════════════════════════════
export function handleFrmRecallId(args) {
  const missingId = checkRequired(args.id, 'id');
  if (missingId) return missingId;

  for (const layer of ['flash', 'timber', 'furnace', 'archive']) {
    const { err: dbErr, db } = getDB(layer);
    if (dbErr || !db) continue;

    const { rows } = querySQL(db,
      `SELECT * FROM memories WHERE id=?`, [args.id], `recall_by_id:${layer}`
    );
    if (rows.length > 0) {
      return success({ ...rows[0], layer });
    }
  }
  return fail(ERR.DB_NOT_FOUND, `id: ${args.id}`);
}
