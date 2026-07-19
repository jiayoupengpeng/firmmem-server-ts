/**
 * 任务黑板（Task Runtime）— 流水线执行状态持久化
 *
 * 命名空间：task_runtime（存储在 process.db 的 task_runtime 表）
 * 配套工具：task_create / task_update / task_query
 */
import { getDB, execSQL, querySQL } from '../utils/db.js';
import { ERR, success, fail, paramError, checkRequired } from '../utils/errors.js';

// ═══════════════════════════════════════
//  task_create — 创建新任务
// ═══════════════════════════════════════
export function handleTaskCreate(args) {
  const e1 = checkRequired(args.task_id, 'task_id');
  if (e1) return e1;

  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const context = JSON.stringify(args.context || {});
  const pipelineId = args.pipeline_id || '';

  const sql = `INSERT INTO task_runtime (task_id, pipeline_id, status, context, created_at, updated_at)
               VALUES (?, ?, 'pending', ?, datetime('now'), datetime('now'))
               ON CONFLICT(task_id) DO UPDATE SET
                 context=excluded.context, updated_at=datetime('now')`;
  const sqlErr = execSQL(db, sql, [args.task_id, pipelineId, context], 'task_create');
  if (sqlErr) return sqlErr;

  return success({ task_id: args.task_id, status: 'pending', action: 'created' });
}

// ═══════════════════════════════════════
//  task_update — 更新任务状态
// ═══════════════════════════════════════
export function handleTaskUpdate(args) {
  const e1 = checkRequired(args.task_id, 'task_id');
  if (e1) return e1;

  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const sets = [];
  const params = [];

  if (args.status) {
    sets.push('status=?');
    params.push(args.status);
  }
  if (args.current_node !== undefined) {
    sets.push('current_node=?');
    params.push(args.current_node);
  }
  if (args.completed_nodes !== undefined) {
    sets.push('completed_nodes=?');
    params.push(JSON.stringify(args.completed_nodes));
  }
  if (args.failed_nodes !== undefined) {
    sets.push('failed_nodes=?');
    params.push(JSON.stringify(args.failed_nodes));
  }
  if (args.context !== undefined) {
    sets.push('context=?');
    params.push(JSON.stringify(args.context));
  }
  if (args.result !== undefined) {
    sets.push('result=?');
    params.push(JSON.stringify(args.result));
  }
  if (args.error !== undefined) {
    sets.push('error=?');
    params.push(args.error);
  }

  if (sets.length === 0) {
    return paramError(ERR.PARAM_MISSING, 'fields', 'no fields to update');
  }

  sets.push("updated_at=datetime('now')");
  params.push(args.task_id);

  const sqlErr = execSQL(db,
    `UPDATE task_runtime SET ${sets.join(', ')} WHERE task_id=?`,
    params, 'task_update'
  );
  if (sqlErr) return sqlErr;

  return success({ task_id: args.task_id, updated: sets.length });
}

// ═══════════════════════════════════════
//  task_query — 查询任务状态
// ═══════════════════════════════════════
export function handleTaskQuery(args) {
  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const conditions = [];
  const params = [];

  if (args.task_id) {
    conditions.push('task_id=?');
    params.push(args.task_id);
  }
  if (args.status) {
    conditions.push('status=?');
    params.push(args.status);
  }
  if (args.pipeline_id) {
    conditions.push('pipeline_id=?');
    params.push(args.pipeline_id);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = args.limit || 20;

  const { rows } = querySQL(db,
    `SELECT * FROM task_runtime ${where} ORDER BY updated_at DESC LIMIT ?`,
    [...params, limit], 'task_query'
  );

  const results = rows.map(r => ({
    ...r,
    completed_nodes: safeParse(r.completed_nodes, []),
    failed_nodes: safeParse(r.failed_nodes, []),
    context: safeParse(r.context, {}),
    result: safeParse(r.result, {}),
  }));

  return success(results, { total: results.length });
}

function safeParse(str, fallback) {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}
