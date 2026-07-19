/**
 * Process Spec 管理工具
 *
 * 命名空间：process_spec（存储在 process.db 的 process_spec 表中）
 * 配套工具：process_save / process_query / process_list
 */
import { getDB, execSQL, querySQL } from '../utils/db.js';
import { ERR, success, fail, paramError, checkRequired, checkType, checkArray } from '../utils/errors.js';
import { buildDependencyList, kahnSort, expandChain } from '../utils/topoSort.js';

// ═══════════════════════════════════════
//  process_save — 创建/更新工序
// ═══════════════════════════════════════
export function handleProcessSave(args) {
  // Level 1: 校验
  const e1 = checkRequired(args.process_id, 'process_id');
  if (e1) return e1;
  const e2 = checkRequired(args.name, 'name');
  if (e2) return e2;

  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const aliases = JSON.stringify(args.aliases || []);
  const preProcess = JSON.stringify(args.pre_process || []);
  const nextProcess = JSON.stringify(args.next_process || []);
  const inputSchema = JSON.stringify(args.input_schema || {});
  const outputSchema = JSON.stringify(args.output_schema || {});
  const bindTools = JSON.stringify(args.bind_tools || []);
  const gateRules = JSON.stringify(args.gate_rules || []);
  const retryMax = args.retry_max ?? 3;
  const priority = args.priority ?? 5;
  const status = args.status || 'active';

  // UPSERT
  const sql = `INSERT INTO process_spec (process_id, name, aliases, category, pre_process, next_process,
                 input_schema, output_schema, bind_tools, gate_rules, retry_max, priority, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
               ON CONFLICT(process_id) DO UPDATE SET
                 name=excluded.name, aliases=excluded.aliases, category=excluded.category,
                 pre_process=excluded.pre_process, next_process=excluded.next_process,
                 input_schema=excluded.input_schema, output_schema=excluded.output_schema,
                 bind_tools=excluded.bind_tools, gate_rules=excluded.gate_rules,
                 retry_max=excluded.retry_max, priority=excluded.priority,
                 status=excluded.status, updated_at=datetime('now')`;
  const sqlErr = execSQL(db, sql, [
    args.process_id, args.name, aliases, args.category || '', preProcess, nextProcess,
    inputSchema, outputSchema, bindTools, gateRules, retryMax, priority, status,
  ], 'process_save');
  if (sqlErr) return sqlErr;

  return success({ process_id: args.process_id, action: 'saved' });
}

// ═══════════════════════════════════════
//  process_query — 按条件查询工序
// ═══════════════════════════════════════
export function handleProcessQuery(args) {
  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const conditions = [];
  const params = [];

  // 精确匹配
  if (args.process_id) {
    conditions.push('process_id=?');
    params.push(args.process_id);
  }
  if (args.category) {
    conditions.push('category=?');
    params.push(args.category);
  }
  if (args.status) {
    conditions.push('status=?');
    params.push(args.status);
  }
  // 别名模糊匹配（一级触发索引）
  if (args.keyword) {
    conditions.push('(name LIKE ? OR aliases LIKE ? OR category LIKE ?)');
    const like = `%${args.keyword}%`;
    params.push(like, like, like);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = args.limit || 50;

  const { rows } = querySQL(db,
    `SELECT * FROM process_spec ${where} ORDER BY priority ASC, name ASC LIMIT ?`,
    [...params, limit], 'process_query'
  );

  // 解析 JSON 字段
  const results = rows.map(r => ({
    ...r,
    aliases: safeParse(r.aliases, []),
    pre_process: safeParse(r.pre_process, []),
    next_process: safeParse(r.next_process, []),
    input_schema: safeParse(r.input_schema, {}),
    output_schema: safeParse(r.output_schema, {}),
    bind_tools: safeParse(r.bind_tools, []),
    gate_rules: safeParse(r.gate_rules, []),
  }));

  // 如果命中，自动补全前置/后置链路（二级依赖索引）
  if (args.process_id && args.expand_chain !== false) {
    const hit = results[0];
    if (hit) {
      // 查全部 active 工序用于链路补齐
      const { rows: allRows } = querySQL(db,
        `SELECT * FROM process_spec WHERE status='active'`, [], 'process_query_all'
      );
      const allProcesses = allRows.map(r => ({
        ...r,
        pre_process: safeParse(r.pre_process, []),
        next_process: safeParse(r.next_process, []),
      }));

      const expanded = expandChain(allProcesses, args.process_id);
      return success({
        hit: hit,
        expanded_chain: expanded,
        chain_count: expanded.length,
      }, { query: args, expanded: true });
    }
  }

  return success(results, { total: results.length, query: args });
}

// ═══════════════════════════════════════
//  process_list — 列出工序（按类目分组）
// ═══════════════════════════════════════
export function handleProcessList(args) {
  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const status = args.status || 'active';
  const { rows } = querySQL(db,
    `SELECT process_id, name, aliases, category, priority, status FROM process_spec
     WHERE status=? ORDER BY category, priority ASC`,
    [status], 'process_list'
  );

  // 按类目分组
  const grouped = {};
  for (const r of rows) {
    const cat = r.category || 'uncategorized';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push({
      process_id: r.process_id,
      name: r.name,
      aliases: safeParse(r.aliases, []),
      priority: r.priority,
      status: r.status,
    });
  }

  return success({
    total: rows.length,
    categories: Object.keys(grouped).length,
    groups: grouped,
  }, { status });
}

// ═══════════════════════════════════════
//  process_validate_dag — 验证工序 DAG
// ═══════════════════════════════════════
export function handleProcessValidateDAG(args) {
  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const { rows: allRows } = querySQL(db,
    `SELECT * FROM process_spec WHERE status='active'`, [], 'dag_validation'
  );
  if (allRows.length === 0) {
    return success({ valid: true, error: null, sequence: [], cycles: [], note: 'no active processes' });
  }

  const processes = allRows.map(r => ({
    ...r,
    pre_process: safeParse(r.pre_process, []),
    next_process: safeParse(r.next_process, []),
  }));

  // 验证每个节点的 pre_process 引用是否存在
  const allIds = new Set(processes.map(p => p.process_id));
  const errors = [];
  for (const p of processes) {
    for (const preId of p.pre_process) {
      if (!allIds.has(preId)) {
        errors.push(`${p.process_id}: pre_process ${preId} not found`);
      }
    }
    for (const nextId of p.next_process) {
      if (!allIds.has(nextId)) {
        errors.push(`${p.process_id}: next_process ${nextId} not found`);
      }
    }
  }

  if (errors.length > 0) {
    return success({
      valid: false, errors, sequence: [], cycles: [],
      process_count: processes.length,
    });
  }

  // 拓扑排序
  const nodeList = buildDependencyList(processes);
  const sortResult = kahnSort(nodeList);

  return success({
    valid: sortResult.ok,
    error: sortResult.error,
    sequence: sortResult.sequence,
    cycles: sortResult.cycles,
    process_count: processes.length,
  });
}

// ═══════════════════════════════════════
//  辅助
// ═══════════════════════════════════════
function safeParse(str, fallback) {
  if (!str || str === '[]' || str === '{}') return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}
