# FirmMem WASM — 四层结构化记忆 MCP 服务

基于 **sql.js**（WebAssembly SQLite）的四层分层记忆 MCP 系统，零原生绑定，可打包为单文件 exe。

## 四层记忆生命周期

```
写入 → flash（短时）→ timber（中频）→ furnace（长固）
         ↓ 低分自动归档
      archive（冷库）
```

| 层级 | 职责 | 初始化 |
|------|------|--------|
| flash | 短时/低稳定记忆，默认写入层 | 强制 |
| timber | 中频记忆，频次提升后自动留存 | 强制 |
| furnace | 长期固化，高价值记忆永久驻留 | 强制 |
| archive | 低分归档冷库 | 惰性（首次归档时自动创建） |

## 两套运行模式

### 模式 A：源码开发运行

```bash
git clone https://github.com/jiayoupengpeng/firmmem-server-ts.git
cd firmmem-server-ts
npm install
node index.js
```

### 模式 B：Windows EXE 打包分发

```bash
# 一键打包命令
npx esbuild index.js --bundle --platform=node --format=esm --outfile=dist/bundle.mjs --external:sql.js
npx pkg --no-bytecode dist/bundle.mjs --targets node18-win-x64 --output firmmem-mcp.exe

# 将 sql-wasm.wasm 复制到 exe 同目录
copy node_modules\sql.js\dist\sql-wasm.wasm .

# 分发：firmmem-mcp.exe + sql-wasm.wasm 两个文件
```

> **已知限制**：exe 运行时需要同目录下的 `sql-wasm.wasm` 文件，无法单文件全内嵌。打包后为双文件分发。

## Hermes MCP 配置模板

```yaml
# Hermes config.yaml 添加以下条目
mcp_servers:
  firmmem_ts:
    command: C:/Tools/HermesMCP/firmmem-mcp.exe
    timeout: 6000
    auto_start: true
    auto_restart: true
```

或源码模式：

```yaml
  firmmem_ts:
    command: C:/Program Files/nodejs/node.exe
    args:
      - C:/Tools/HermesMCP/src/index.js
    cwd: C:/Tools/HermesMCP/src
    timeout: 6000
    auto_start: true
    auto_restart: true
```

## 9 个 MCP 工具

| 工具 | 功能 | 是否修复 |
|------|------|---------|
| `write_core_fact` | 写入记忆到指定层级 | — |
| `frm_recall_top` | 六维加权召回，带 score | — |
| `search_memory` | 模糊检索（无 score） | ✅ 修复：委托 frmRecallTop |
| `read_recent_memory` | 读取近期记忆 | ✅ 修复：委托 frmRecallTop |
| `update_memory` | 更新指定字段 | — |
| `delete_memory` | 删除记忆 | — |
| `memory_decay_all` | 全库遗忘衰减 | — |
| `archive_low_score_memory` | 低分归档（完整报告） | ✅ 修复：防 UNIQUE 冲突 + 分层报告 |
| `get_memory_projection` | 热力投影 | — |

## 归档功能说明

调用 `archive_low_score_memory` 返回完整报告：

```json
{
  "threshold": 5,
  "sessionRound": 120,
  "totalScanned": 3,
  "totalMoved": 1,
  "layers": {
    "flash":  { "scanned": 2, "moved": 1 },
    "timber": { "scanned": 1, "moved": 0 }
  },
  "movedList": [
    {
      "id": 2,
      "fromLayer": "flash",
      "namespace": "wasm_test",
      "preview": "2026-07-18 FirmMem WASM正式版打包完成..."
    }
  ]
}
```

| 字段 | 说明 |
|------|------|
| threshold | 归档阈值 |
| sessionRound | 计算轮次 |
| totalScanned | 总扫描条数（仅解锁记录） |
| totalMoved | 总迁移条数 |
| layers.flash/timber | 每层扫描/迁移明细 |
| movedList[] | 归档条目明细（id、原层级、命名空间、文本预览） |

## FRM 打分公式

```
score = w_r × recency + w_f × frequency + w_m × magnitude
        + w_rel × relevance + w_s × stability - w_risk × risk_score
```

权重 `w_r`/`w_f`/`w_m`/`w_rel`/`w_s`/`w_risk` 可在每次 `frm_recall_top` 调用时自定义。

## 已知客观限制

1. **exe 双文件依赖**：pkg 打包后必须将 `sql-wasm.wasm`（653KB）放置在 exe 同级目录，无法单文件全内嵌。
2. **四库独立自增 ID**：各层数据库独立自增主键，跨层迁移可能出现 ID 碰撞。长期方案：全局 UUID。
3. **archive 惰性创建**：archive.db 在首次归档时自动生成，服务启动时不预创建。
4. **`nul` 残留文件**：Windows 保留文件名冲突可能产生 0B 的 `nul` 文件，属系统行为，不影响运行。

## 全功能测试清单

```bash
# 写入 → timber (锁定) / flash (解锁)
write_core_fact(layer=timber, is_locked=true)
write_core_fact(layer=flash, is_locked=false)

# 召回 + 检索
frm_recall_top(keyword, weights)
search_memory(keyword)
read_recent_memory(namespace, limit)

# 更新 + 衰减
update_memory(id, tags)
memory_decay_all(sessionRound)

# 归档（验证：锁定记录不归档、低分自动迁移、报告结构完整）
archive_low_score_memory(threshold, sessionRound, weights)

# 删除
delete_memory(id)
```

## 仓库

- **仓库地址**: https://github.com/jiayoupengpeng/firmmem-server-ts
- **当前分支**: `feat-sqljs-wasm-release`
- **基线版本**: `v1.0-stable`（better-sqlite3 版），`feat-sqljs-wasm-release`（sql.js WASM 版）
