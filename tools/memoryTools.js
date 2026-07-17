import {
  WriteCoreFactSchema,
  FrmRecallSchema,
  DecayAllSchema,
  ArchiveSchema,
  ProjectionSchema,
  SearchMemorySchema,
  ReadRecentMemorySchema,
  UpdateMemorySchema,
  DeleteMemorySchema
} from "../schema.js";
import {
  writeCoreFact,
  frmRecallTop,
  decayAllRecency,
  archiveLowScoreFacts,
  getProjectionData,
  searchMemory,
  readRecentMemory,
  updateMemory,
  deleteMemory
} from "../utils/db.js";

export function registerAllTools(server, globalWeights) {
  // 1.写入记忆（带FRM六维标签）
  server.tool(
    "write_core_fact",
    "持久保存一条长期核心记忆，携带FRM六维打分标签，用于后续加权召回",
    WriteCoreFactSchema.shape,
    async (args) => {
      const result = writeCoreFact(args, args.layer);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
      };
    }
  );

  // 2.FRM六维加权召回（核心检索工具，替代原生模糊搜索）
  server.tool(
    "frm_recall_top",
    "六维数学公式加权打分召回高分关联记忆，无向量RAG",
    FrmRecallSchema.shape,
    async (args) => {
      const list = frmRecallTop(args, globalWeights);
      return {
        content: [{ type: "text", text: JSON.stringify(list, null, 2) }]
      };
    }
  );

  // 3.会话结束全局遗忘衰减
  server.tool(
    "memory_decay_all",
    "批量衰减所有未锁定记忆的时间权重，模拟人类遗忘机制",
    DecayAllSchema.shape,
    async (args) => {
      const result = decayAllRecency(args.session_round, args.decay_rate);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
      };
    }
  );

  // 4.低分冷归档
  server.tool(
    "archive_low_score_memory",
    "总分低于阈值的记忆自动移入archive冷库，减少检索压力",
    ArchiveSchema.shape,
    async (args) => {
      const w = {
        w_r: args.w_r, w_f: args.w_f, w_m: args.w_m,
        w_rel: args.w_rel, w_s: args.w_s, w_risk: args.w_risk
      };
      const result = archiveLowScoreFacts(args.threshold, args.session_round, w);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
      };
    }
  );

  // 5.记忆冷热投影坐标（可视化面板用）
  server.tool(
    "get_memory_projection",
    "输出所有记忆Recency-Magnitude二维坐标，用于绘制冷热分布图",
    ProjectionSchema.shape,
    async () => {
      const points = getProjectionData();
      return {
        content: [{ type: "text", text: JSON.stringify(points, null, 2) }]
      };
    }
  );

  // 原生调试工具-关键词模糊检索
  server.tool(
    "search_memory",
    "纯文本模糊检索，仅调试使用，业务流程使用frm_recall_top",
    SearchMemorySchema.shape,
    async (args) => {
      const list = searchMemory(args);
      return {
        content: [{ type: "text", text: JSON.stringify(list, null, 2) }]
      };
    }
  );

  // 原生调试工具-读取近期记忆
  server.tool(
    "read_recent_memory",
    "读取最新创建的一批记忆记录，调试专用",
    ReadRecentMemorySchema.shape,
    async (args) => {
      const list = readRecentMemory(args);
      return {
        content: [{ type: "text", text: JSON.stringify(list, null, 2) }]
      };
    }
  );

  // 更新记忆
  server.tool(
    "update_memory",
    "根据id修改已存在记忆内容",
    UpdateMemorySchema.shape,
    async (args) => {
      const { id, ...rest } = args;
      const result = updateMemory(id, rest);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
      };
    }
  );

  // 删除记忆
  server.tool(
    "delete_memory",
    "根据id永久删除一条记忆",
    DeleteMemorySchema.shape,
    async (args) => {
      const result = deleteMemory(args.id);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
      };
    }
  );
}