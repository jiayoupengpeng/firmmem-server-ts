/**
 * Pipeline 流水线模板管理 + 拓扑排程
 *
 * 命名空间：pipeline_tpl（存储在 process.db 的 pipeline_tpl 表）
 * 配套工具：pipeline_save / pipeline_query / pipeline_generate
 */
import { getDB, execSQL, querySQL } from '../utils/db.js';
import { ERR, success, fail, paramError, checkRequired } from '../utils/errors.js';
import { buildDependencyList, kahnSort, validateDAG } from '../utils/topoSort.js';

// ═══════════════════════════════════════
//  pipeline_save — 保存流水线模板
// ═══════════════════════════════════════
export function handlePipelineSave(args) {
  const e1 = checkRequired(args.tpl_id, 'tpl_id');
  if (e1) return e1;
  const e2 = checkRequired(args.name, 'name');
  if (e2) return e2;

  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const nodes = JSON.stringify(args.nodes || []);
  const edges = JSON.stringify(args.edges || []);
  const tags = JSON.stringify(args.tags || []);
  const desc = args.description || '';
  const status = args.status || 'active';

  const sql = `INSERT INTO pipeline_tpl (tpl_id, name, description, nodes, edges, tags, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
               ON CONFLICT(tpl_id) DO UPDATE SET
                 name=excluded.name, description=excluded.description,
                 nodes=excluded.nodes, edges=excluded.edges, tags=excluded.tags,
                 status=excluded.status, updated_at=datetime('now')`;
  const sqlErr = execSQL(db, sql, [args.tpl_id, args.name, desc, nodes, edges, tags, status], 'pipeline_save');
  if (sqlErr) return sqlErr;

  return success({ tpl_id: args.tpl_id, action: 'saved' });
}

// ═══════════════════════════════════════
//  pipeline_query — 查询流水线模板
// ═══════════════════════════════════════
export function handlePipelineQuery(args) {
  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const conditions = [];
  const params = [];

  if (args.tpl_id) {
    conditions.push('tpl_id=?');
    params.push(args.tpl_id);
  }
  if (args.tag) {
    conditions.push('tags LIKE ?');
    params.push(`%${args.tag}%`);
  }
  if (args.status) {
    conditions.push('status=?');
    params.push(args.status);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = args.limit || 20;

  const { rows } = querySQL(db,
    `SELECT * FROM pipeline_tpl ${where} ORDER BY updated_at DESC LIMIT ?`,
    [...params, limit], 'pipeline_query'
  );

  const results = rows.map(r => ({
    ...r,
    nodes: safeParse(r.nodes, []),
    edges: safeParse(r.edges, []),
    tags: safeParse(r.tags, []),
  }));

  return success(results, { total: results.length });
}

// ═══════════════════════════════════════
//  pipeline_generate — 从工序自动生成 DAG 流水线
// ═══════════════════════════════════════
export function handlePipelineGenerate(args) {
  const e1 = checkRequired(args.process_ids, 'process_ids');
  if (e1) return e1;
  if (!Array.isArray(args.process_ids)) {
    return paramError(ERR.PARAM_TYPE, 'process_ids', 'expected array');
  }
  if (args.process_ids.length === 0) {
    return paramError(ERR.PARAM_INVALID, 'process_ids', 'cannot be empty');
  }

  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  // 查询选中工序
  const placeholders = args.process_ids.map(() => '?').join(',');
  const { rows } = querySQL(db,
    `SELECT * FROM process_spec WHERE process_id IN (${placeholders}) AND status='active'`,
    args.process_ids, 'pipeline_generate_fetch'
  );

  if (rows.length === 0) {
    return fail(ERR.DB_NOT_FOUND, 'no matching processes found');
  }

  // 解析工序
  const processes = rows.map(r => ({
    process_id: r.process_id,
    name: r.name,
    pre_process: safeParse(r.pre_process, []),
    next_process: safeParse(r.next_process, []),
    bind_tools: safeParse(r.bind_tools, []),
    gate_rules: safeParse(r.gate_rules, []),
    retry_max: r.retry_max,
    priority: r.priority,
  }));

  // 构建节点列表（含依赖）
  const nodeList = processes.map(p => {
    const deps = (p.pre_process || [])
      .filter(d => args.process_ids.includes(d));
    return { id: p.process_id, deps };
  });

  // 拓扑排序
  const sortResult = kahnSort(nodeList);

  if (!sortResult.ok) {
    return success({
      ok: false, error: sortResult.error, cycles: sortResult.cycles,
      processes: processes.map(p => ({ id: p.process_id, name: p.name })),
    }, { generated: false });
  }

  // 生成 edges
  const edges = [];
  for (const p of processes) {
    for (const dep of (p.pre_process || [])) {
      if (args.process_ids.includes(dep)) {
        edges.push({ from: dep, to: p.process_id });
      }
    }
  }

  // 生成节点配置（含完整上下文）
  const orderedNodes = sortResult.sequence.map(id => {
    const p = processes.find(x => x.process_id === id);
    return {
      process_id: p.process_id,
      name: p.name,
      bind_tools: p.bind_tools,
      gate_rules: p.gate_rules,
      retry_max: p.retry_max,
    };
  });

  return success({
    ok: true,
    dag: {
      nodes: orderedNodes,
      edges,
      sequence: sortResult.sequence,
      parallel_groups: [], // 可由上层按 batch 分组
    },
    process_count: processes.length,
  }, { generated: true, algorithm: 'kahn' });
}

function safeParse(str, fallback) {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}
