/**
 * Skill 自动扫描入库 — 解析 .md 头部元数据 → 校验 → 去重 → 批量写入 process_spec
 *
 * 使用方式：
 *   skill_scan({ dir: "C:/Users/Peng/AppData/Local/hermes/skills" })
 *     → 扫描所有 SKILL.md
 *     → 解析 YAML frontmatter
 *     → 写入 process_spec
 *     → 返回导入统计
 */
import { getDB, execSQL, querySQL } from '../utils/db.js';
import { ERR, success, fail, paramError, checkRequired } from '../utils/errors.js';
import fs from 'fs';
import path from 'path';

// ═══════════════════════════════════════
//  skill_scan — 扫描并入库
// ═══════════════════════════════════════
export function handleSkillScan(args) {
  const scanDir = args.dir || path.join(process.env.LOCALAPPDATA || process.cwd(), 'hermes', 'skills');

  // 校验目录存在
  if (!fs.existsSync(scanDir)) {
    return fail(ERR.PARAM_INVALID, `directory not found: ${scanDir}`);
  }

  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  // 递归扫描所有 SKILL.md
  const skillFiles = [];
  findSkillFiles(scanDir, skillFiles);

  const results = { scanned: 0, imported: 0, skipped: 0, errors: [] };

  for (const filePath of skillFiles) {
    results.scanned++;
    try {
      const result = importSingleSkill(db, filePath);
      if (result.imported) {
        results.imported++;
      } else {
        results.skipped++;
        if (result.reason) results.errors.push({ file: filePath, reason: result.reason });
      }
    } catch (e) {
      results.errors.push({ file: filePath, reason: e.message });
    }
  }

  return success(results, {
    directory: scanDir,
    files_found: results.scanned,
  });
}

// ═══════════════════════════════════════
//  skill_scan_status — 查看已入库的 skill 统计
// ═══════════════════════════════════════
export function handleSkillScanStatus() {
  const { err: dbErr, db } = getDB('process');
  if (dbErr) return dbErr;

  const { rows } = querySQL(db,
    `SELECT category, COUNT(*) as count FROM process_spec
     WHERE status='active' GROUP BY category ORDER BY count DESC`,
    [], 'skill_scan_status'
  );

  return success(rows, { total: rows.reduce((s, r) => s + r.count, 0) });
}

// ═══════════════════════════════════════
//  内部函数
// ═══════════════════════════════════════

function findSkillFiles(dir, results) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        findSkillFiles(fullPath, results);
      } else if (entry.name.toLowerCase() === 'skill.md') {
        results.push(fullPath);
      }
    }
  } catch { /* skip unreadable dirs */ }
}

function importSingleSkill(db, filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');

  // 解析 frontmatter：---\n...\n---
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  if (!fmMatch) {
    return { imported: false, reason: 'no YAML frontmatter' };
  }

  const frontmatter = parseYamlLines(fmMatch[1]);
  if (!frontmatter.name) {
    return { imported: false, reason: 'missing name in frontmatter' };
  }

  // 检查去重
  const processId = slugify(frontmatter.name);
  const { rows: existing } = querySQL(db,
    'SELECT process_id FROM process_spec WHERE process_id=?', [processId], 'skill_dedup'
  );
  if (existing.length > 0) {
    // 已存在，对比更新时间
    return { imported: false, reason: 'already exists', process_id: processId };
  }

  // 提取工序字段
  const category = frontmatter.category || frontmatter.tags?.[0] || 'uncategorized';
  const tags = Array.isArray(frontmatter.tags) ? frontmatter.tags :
               frontmatter.tags ? [frontmatter.tags] : [];

  // 从 description 和 body 提取 bind_tools 关键词
  const desc = frontmatter.description || '';
  const body = content.slice(fmMatch[0].length);
  const toolHints = extractToolHints(desc + '\n' + body);

  // 写入 process_spec
  const sql = `INSERT INTO process_spec (process_id, name, aliases, category, pre_process, next_process,
                 input_schema, output_schema, bind_tools, gate_rules, retry_max, priority, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'), datetime('now'))`;
  execSQL(db, sql, [
    processId, frontmatter.name, JSON.stringify([frontmatter.name, ...tags, ...tags.map(t => t.toLowerCase())]),
    category, '[]', '[]', '{}', '{}',
    JSON.stringify(toolHints), '[]', 3, 5,
  ], 'skill_import');

  return { imported: true, process_id: processId, name: frontmatter.name, category };
}

function parseYamlLines(text) {
  const result = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s*(.*)/);
    if (match) {
      let val = match[2].trim();
      // 简单数组解析
      if (val.startsWith('[') && val.endsWith(']')) {
        try { val = JSON.parse(val); } catch { val = val.slice(1, -1).split(',').map(s => s.trim().replace(/"/g, '')); }
      }
      result[match[1]] = val;
    }
  }
  return result;
}

function slugify(name) {
  return name.toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function extractToolHints(text) {
  const toolPatterns = ['retrieve', 'search', 'calculator', 'diagram', 'file_read', 'file_write',
    'shell', 'python_repl', 'http_request', 'web_search', 'web_extract', 'terminal',
    'clarify', 'delegate_task', 'skill_view'];
  const found = [];
  const lower = text.toLowerCase();
  for (const tool of toolPatterns) {
    if (lower.includes(tool) || lower.includes(tool.replace('_', ' '))) {
      found.push(tool);
    }
  }
  return found;
}
