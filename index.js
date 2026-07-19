/**
 * FirmMem MCP Server — 入口
 * 注册所有工具 handler，使用统一响应格式
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { initAllDB, getInitStatus } from './utils/db.js';
import { ERR, success, fail, getHealth } from './utils/errors.js';

// 记忆工具
import {
  handleWriteCoreFact, handleFrmRecallTop, handleSearchMemory,
  handleReadRecentMemory, handleUpdateMemory, handleDeleteMemory,
  handleMemoryDecayAll, handleArchiveLowScoreMemory,
  handleGetMemoryProjection, handleFrmRecallId,
} from './tools/memoryTools.js';

// 工序管理
import { handleProcessSave, handleProcessQuery, handleProcessList, handleProcessValidateDAG } from './tools/processTools.js';

// 流水线管理
import { handlePipelineSave, handlePipelineQuery, handlePipelineGenerate } from './tools/pipelineTools.js';

// 任务黑板
import { handleTaskCreate, handleTaskUpdate, handleTaskQuery } from './tools/taskTools.js';

// Skill自动入库
import { handleSkillScan, handleSkillScanStatus } from './tools/skillScanner.js';

// ── 工具注册表 ──
const TOOL_HANDLERS = {
  // 记忆工具
  write_core_fact:       { handler: handleWriteCoreFact,       desc: '持久保存一条长期核心记忆，携带FRM六维打分标签' },
  frm_recall_top:        { handler: handleFrmRecallTop,        desc: '六维加权召回高分关联记忆' },
  frm_recall_id:         { handler: handleFrmRecallId,         desc: '按ID精确召回单条记忆' },
  search_memory:         { handler: handleSearchMemory,        desc: '纯文本模糊检索全层记忆（调试用）' },
  read_recent_memory:    { handler: handleReadRecentMemory,    desc: '读取最新创建的记忆记录' },
  update_memory:         { handler: handleUpdateMemory,         desc: '修改已存在记忆内容' },
  delete_memory:         { handler: handleDeleteMemory,         desc: '永久删除一条记忆' },
  memory_decay_all:      { handler: handleMemoryDecayAll,       desc: '批量衰减未锁定记忆的时间权重' },
  archive_low_score_memory: { handler: handleArchiveLowScoreMemory, desc: '低分记忆移入archive冷库' },
  get_memory_projection: { handler: handleGetMemoryProjection,  desc: '输出所有记忆Recency-Magnitude二维坐标' },

  // 工序管理
  process_save:          { handler: handleProcessSave,          desc: '创建/更新结构化工序' },
  process_query:         { handler: handleProcessQuery,         desc: '按条件查询工序（含自动链路补齐）' },
  process_list:          { handler: handleProcessList,          desc: '列出工序（按类目分组）' },
  process_validate_dag:  { handler: handleProcessValidateDAG,   desc: '验证全工序 DAG 拓扑合法性' },

  // 流水线模板
  pipeline_save:         { handler: handlePipelineSave,         desc: '保存流水线模板' },
  pipeline_query:        { handler: handlePipelineQuery,        desc: '查询流水线模板' },
  pipeline_generate:     { handler: handlePipelineGenerate,     desc: '从工序自动生成 DAG 流水线（拓扑排序）' },

  // 任务黑板
  task_create:           { handler: handleTaskCreate,           desc: '创建新任务' },
  task_update:           { handler: handleTaskUpdate,           desc: '更新任务状态' },
  task_query:            { handler: handleTaskQuery,            desc: '查询任务状态' },

  // Skill 自动入库
  skill_scan:            { handler: handleSkillScan,            desc: '扫描本地 Skill 目录并自动入库' },
  skill_scan_status:     { handler: handleSkillScanStatus,      desc: '查看已入库 Skill 统计' },
};

// ── Server 初始化 ──
const server = new Server(
  { name: 'firmmem-server-ts', version: '1.2.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: Object.entries(TOOL_HANDLERS).map(([name, spec]) => ({
    name,
    description: spec.desc,
    inputSchema: { type: 'object', properties: {} },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const tool = TOOL_HANDLERS[name];

  if (!tool) {
    return {
      content: [{ type: 'text', text: JSON.stringify(fail(ERR.PARAM_INVALID, `unknown tool: ${name}`)) }],
    };
  }

  try {
    const result = tool.handler(args || {});
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
    };
  } catch (e) {
    const errResp = { code: 60005, message: '内部未知错误', error_type: 'INTERNAL_ERROR', detail: e.message };
    return {
      content: [{ type: 'text', text: JSON.stringify(errResp) }],
    };
  }
});

// ── 启动 ──
async function main() {
  // 初始化数据库
  await initAllDB();
  const status = getInitStatus();
  console.error(`[FIRMMEM-TS] MCP进程成功启动，数据库状态:`, JSON.stringify(status));

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(console.error);
