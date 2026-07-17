import { z } from "zod";

// 写入记忆 FRM六维入参
export const WriteCoreFactSchema = z.object({
  fact_text: z.string().describe("需要持久存储的核心文本"),
  summary: z.string().describe("简短摘要，提升检索效率"),
  tags: z.string().describe("英文逗号分隔标签"),
  namespace: z.string().optional().default(""),
  is_locked: z.boolean().optional().default(false),
  created_round: z.number().int().describe("创建时会话轮次，计算新鲜度"),
  magnitude: z.number().describe("内容基础价值权重"),
  stability: z.number().int().min(0).max(1).describe("0草稿未验证 / 1闭环确认"),
  risk_score: z.number().describe("高危操作扣分基数"),
  layer: z.enum(["flash", "timber", "furnace"]).optional().default("flash")
});

// FRM加权召回
export const FrmRecallSchema = z.object({
  keyword: z.string(),
  session_round: z.number().int(),
  limit: z.number().int().min(1).max(30).default(3),
  namespace: z.string().optional(),
  w_r: z.number(),
  w_f: z.number(),
  w_m: z.number(),
  w_rel: z.number(),
  w_s: z.number(),
  w_risk: z.number()
});

// 全局遗忘衰减
export const DecayAllSchema = z.object({
  session_round: z.number().int(),
  decay_rate: z.number().default(0.08)
});

// 低分归档
export const ArchiveSchema = z.object({
  threshold: z.number().default(25),
  session_round: z.number().int(),
  w_r: z.number(),
  w_f: z.number(),
  w_m: z.number(),
  w_rel: z.number(),
  w_s: z.number(),
  w_risk: z.number()
});

// 投影坐标无参数
export const ProjectionSchema = z.object({});

// 原生调试检索
export const SearchMemorySchema = z.object({
  keyword: z.string(),
  namespace: z.string().optional().default("")
});

// 读取近期
export const ReadRecentMemorySchema = z.object({
  namespace: z.string().optional().default(""),
  limit: z.number().int().default(10)
});

// 更新记忆
export const UpdateMemorySchema = z.object({
  id: z.number().int(),
  fact_text: z.string().optional(),
  summary: z.string().optional(),
  tags: z.string().optional(),
  namespace: z.string().optional(),
  is_locked: z.boolean().optional()
});

// 删除记忆
export const DeleteMemorySchema = z.object({
  id: z.number().int()
});