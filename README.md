# FirmMem Server — 四层结构话记忆 MCP 系统

FirmMem 是一个基于 FRM（Frequency-Recency-Magnitude）六维打分公式的结构化记忆 MCP 服务，为 Hermes Agent 提供持久化、可分层、可衰减、可归档的长期记忆能力。

## 四层库生命周期

```
┌─────────────┐    低分自动归档    ┌─────────────┐
│  flash.db   │ ────────────────→  │ archive.db  │
│  (短时记忆)  │                   │  (归档冷库)  │
└──────┬──────┘                   └─────────────┘
       │ 频次+召回提升
       ▼
┌─────────────┐
│  timber.db  │
│  (中频记忆)  │
└──────┬──────┘
       │ 稳定性提升
       ▼
┌─────────────┐
│ furnace.db  │
│  (长期固化)  │
└─────────────┘
```

- **flash**：短时/低稳定记忆，默认写入层，易衰减
- **timber**：中频记忆，经多次召回频次提升后自动留存
- **furnace**：长期固化层，高稳定/高价值记忆永久驻留
- **archive**：低分归档冷库，惰性初始化，仅归档工具调用时自动生成

## FRM 打分公式

每条记忆的 `score` 由六维加权公式计算：

```
score = w_r × recency + w_f × frequency + w_m × magnitude
        + w_rel × relevance + w_s × stability - w_risk × risk_score
```

其中：

| 维度 | 符号 | 说明 | 默认权重(搜索) | 默认权重(召回) |
|------|------|------|---------------|---------------|
| 新鲜度 | recency | `max(0, 1 - (nowRound - createdRound) × 0.08)` | 0.5 | 1.2 |
| 频次 | frequency | 被召回命中的累加次数 | 0.5 | 0.9 |
| 基础价值 | magnitude | 写入时指定的内容重要性权重 (0.1~3.0) | 1.0 | 2.0 |
| 关联度 | relevance | 标签数量 × 0.5 | 0.3 | 1.1 |
| 稳定性 | stability | 0=未验证, 1=闭环确认 | 0.3 | 1.5 |
| 风险分 | risk_score | 高危操作扣分基数 | 0 | 3.0 |

### 权重 K 值自定义

`frm_recall_top` 工具接受 `w_r`/`w_f`/`w_m`/`w_rel`/`w_s`/`w_risk` 六个权重参数，可在每次调用时按场景动态调整。

## 9 个 MCP 工具

### 1. `write_core_fact` — 写入记忆

```json
{
  "fact_text": "记忆内容（必填）",
  "summary": "简短摘要",
  "tags": "逗号,分隔,标签",
  "namespace": "命名空间（默认 default）",
  "is_locked": false,
  "created_round": 10,
  "magnitude": 2.0,
  "stability": 0,
  "risk_score": 0,
  "layer": "flash"
}
```

**返回**: `{"success": true}`

---

### 2. `frm_recall_top` — 六维加权召回

```json
{
  "keyword": "检索关键词",
  "session_round": 50,
  "limit": 10,
  "namespace": "命名空间（可选，默认全局检索）",
  "w_r": 1.2, "w_f": 0.9, "w_m": 2.0,
  "w_rel": 1.1, "w_s": 1.5, "w_risk": 3.0
}
```

**返回**: `[{id, fact_text, summary, tags, namespace, frequency, magnitude, stability, score, ...}]`

---

### 3. `search_memory` — 模糊检索

```json
{ "keyword": "搜索关键词" }
```

**返回**: 匹配记录数组（无 `score` 字段），如 `[{id, fact_text, ...}]`

---

### 4. `read_recent_memory` — 读取近期记忆

```json
{ "namespace": "命名空间", "limit": 10 }
```

**返回**: 最近创建的记录数组（无 `score` 字段）

---

### 5. `update_memory` — 更新记忆字段

```json
{ "id": 1, "tags": "新标签", "summary": "新摘要" }
```

**返回**: `{"success": true}`

---

### 6. `delete_memory` — 删除记忆

```json
{ "id": 1 }
```

**返回**: `{"success": true, "deleted_rows": 1}`

---

### 7. `memory_decay_all` — 全库遗忘衰减

```json
{ "session_round": 50, "decay_rate": 0.08 }
```

**返回**: `{"flash": 1, "timber": 1}`（衰减的层计数）

---

### 8. `archive_low_score_memory` — 低分归档

```json
{
  "threshold": 10,
  "session_round": 50,
  "w_r": 0.5, "w_f": 0.5, "w_m": 0.5,
  "w_rel": 0.5, "w_s": 0.5, "w_risk": 0
}
```

**返回**: `{"moved": 3}`（迁移至 archive 的记录数）

---

### 9. `get_memory_projection` — 热力投影

```json
{}
```

**返回**: `[{x: created_round, y: magnitude, layer: "timber", id: 1}]`

## 部署固化方案

### 方案 A：NPM 私有包分发

```bash
# 登录私有仓库
npm login --registry=https://your-private-registry
# 发布
npm publish
```

### 方案 B：pkg 打包独立 exe

```bash
# 全局安装 pkg（需要 Node >= 16）
npm install -g pkg

# 打包为 Windows 单文件
npx pkg index.js --targets node18-win-x64 --output firmmem-mcp.exe

# 验证：直接运行
./firmmem-mcp.exe
```

pkg 打包后无需安装 Node.js / npm，单文件直接部署到任意 Windows 环境。

## 系统强制边界约束

1. **USER.md / MEMORY.md 为只读快照**：Hermes 定时将记忆导出为 Markdown 格式的静态快照，仅用于人工查阅和备份。**禁止解析 MD 文本反向写入数据库**。

2. **MCP 工具为唯一操作入口**：所有记忆的新增、更新、频次统计、动态打分、自动衰减归档，仅通过 9 个 MCP 工具执行，**禁止直接读写 SQLite 文件**。

3. **Headroom 完全解耦**：Headroom 仅处理会话对话压缩和源码语义检索，与四层业务记忆互不读写，各司其职。

## 已知设计取舍

- **四库各自独立自增 ID**：当前 flash/timber/furnace 各自维护自增主键，archive 独立。短期可行，但跨库迁移可能产生 ID 冲突。
- **长期优化方向**：切换为全局 UUID（如 `uuid_v7`）替代自增 ID，消除所有跨库 ID 冲突场景。
- **archive 惰性初始化**：archive.db 在首次调用归档工具时自动创建，服务启动时不做强制初始化。

## 仓库信息

- **仓库地址**: https://github.com/jiayoupengpeng/firmmem-server-ts
- **当前稳定版本**: `v1.0-stable`
- **迭代规范**: 所有修改以 main 分支 `v1.0-stable` 为基线，新建 feature 分支测试，全量复测 9 个 MCP 工具后方可合并。
