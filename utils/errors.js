/**
 * FirmMem 统一错误码体系 & 响应构建器
 *
 * 三级错误架构（对标 Strands MCP）：
 *   Level 1 (4xxxx) — 入口参数校验失败，直接返回，不进业务
 *   Level 2 (5xxxx) — SQL/读写异常，分类标记
 *   Level 3 (6xxxx) — 资源回收/服务健康状态
 */

// ===== 错误码定义 =====
const ERR = {
  // ── Level 1: 参数校验 (40001-49999) ──
  PARAM_MISSING:   { code: 40001, level: 1, message: '缺少必填参数' },
  PARAM_INVALID:   { code: 40002, level: 1, message: '参数格式无效' },
  PARAM_TYPE:      { code: 40003, level: 1, message: '参数类型错误' },
  PARAM_RANGE:     { code: 40004, level: 1, message: '参数超出范围' },
  PARAM_CONFLICT:  { code: 40005, level: 1, message: '参数冲突/矛盾' },

  // ── Level 2: 执行异常 (50001-59999) ──
  DB_OPEN_FAIL:       { code: 50001, level: 2, message: '数据库打开失败' },
  DB_QUERY_FAIL:      { code: 50002, level: 2, message: '查询执行失败' },
  DB_WRITE_FAIL:      { code: 50003, level: 2, message: '写入执行失败' },
  DB_READ_FAIL:       { code: 50004, level: 2, message: '读取执行失败' },
  DB_DELETE_FAIL:     { code: 50005, level: 2, message: '删除执行失败' },
  DB_UNIQUE_VIOLATION: { code: 50006, level: 2, message: '唯一约束冲突' },
  DB_NOT_FOUND:       { code: 50007, level: 2, message: '记录不存在' },
  DB_TRANSACTION_FAIL: { code: 50008, level: 2, message: '事务执行失败' },
  DB_MIGRATION_FAIL:  { code: 50009, level: 2, message: '数据库迁移失败' },

  // ── Level 3: 资源/健康 (60001-69999) ──
  WASM_LOAD_FAIL:     { code: 60001, level: 3, message: 'WASM 加载失败' },
  DB_CORRUPT:         { code: 60002, level: 3, message: '数据库文件损坏' },
  RESOURCE_EXHAUSTED: { code: 60003, level: 3, message: '系统资源耗尽' },
  SERVICE_UNHEALTHY:  { code: 60004, level: 3, message: '服务状态异常' },
  INTERNAL_ERROR:     { code: 60005, level: 3, message: '内部未知错误' },

  // ── 成功 ──
  SUCCESS:            { code: 20000, message: '成功' },
};

// ===== 服务健康状态 =====
let serviceHealthy = true;
let lastError = null;
let errorCount = 0;

function markUnhealthy(err) {
  serviceHealthy = false;
  lastError = err;
  errorCount++;
}

function markHealthy() {
  serviceHealthy = true;
  lastError = null;
}

function getHealth() {
  return { healthy: serviceHealthy, lastError, errorCount };
}

// ===== 响应构建器 =====

/** 成功响应 */
function success(data, meta = {}) {
  const resp = { code: 20000, data };
  if (Object.keys(meta).length > 0) resp.metadata = meta;
  return resp;
}

/** 失败响应 */
function fail(errDef, detail = '') {
  const resp = {
    code: errDef.code,
    message: errDef.message,
    error_type: Object.keys(ERR).find(k => ERR[k] === errDef) || 'UNKNOWN',
  };
  if (detail) resp.detail = typeof detail === 'string' ? detail : JSON.stringify(detail);
  return resp;
}

/** Level 1 参数校验失败 */
function paramError(errDef, field, reason) {
  return fail(errDef, `field: ${field}, reason: ${reason}`);
}

/** Level 2 执行异常 */
function execError(errDef, sqlOrOp, origMsg) {
  return fail(errDef, `operation: ${sqlOrOp}, error: ${origMsg}`);
}

/** Level 3 资源异常（同时标记服务不健康） */
function resourceError(errDef, detail) {
  markUnhealthy(`${errDef.message}: ${detail}`);
  return fail(errDef, detail);
}

// ===== 参数校验工具 =====

function checkRequired(value, name) {
  if (value === undefined || value === null || value === '') {
    return paramError(ERR.PARAM_MISSING, name, 'required');
  }
  return null;
}

function checkType(value, name, expectedType) {
  if (typeof value !== expectedType) {
    return paramError(ERR.PARAM_TYPE, name, `expected ${expectedType}, got ${typeof value}`);
  }
  return null;
}

function checkInteger(value, name, min, max) {
  if (!Number.isInteger(value) || (min !== undefined && value < min) || (max !== undefined && value > max)) {
    return paramError(ERR.PARAM_RANGE, name,
      `expected integer${min !== undefined ? ` [${min}` : ''}${max !== undefined ? `..${max}` : ''}${min !== undefined ? ']' : ''}`);
  }
  return null;
}

function checkArray(value, name) {
  if (!Array.isArray(value)) {
    return paramError(ERR.PARAM_TYPE, name, `expected array, got ${typeof value}`);
  }
  return null;
}

// ===== 导出 =====
export {
  ERR,
  serviceHealthy, getHealth, markHealthy, markUnhealthy,
  success, fail, paramError, execError, resourceError,
  checkRequired, checkType, checkInteger, checkArray,
};
