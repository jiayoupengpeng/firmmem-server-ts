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

**一键打包命令（CMD）：**

```batch
cd C:\XXXXXX\firmmem-server-ts

:: 1. 生成打包bundle
npx esbuild index.js --bundle --platform=node --format=cjs --outfile=dist/bundle.cjs

:: 2. 编译Windows exe
npx pkg --no-bytecode --public dist/bundle.cjs --targets node18-win-x64 --output C:\Tools\HermesMCP\firmmem-wasm-mcp.exe

:: 3. 复制配套wasm文件到exe同目录
copy node_modules\sql.js\dist\sql-wasm.wasm C:\Tools\HermesMCP\

:: 4. 跳转exe目录，可直接启动测试
cd C:\Tools\HermesMCP
echo 打包完成，当前目录文件清单：
dir
```

> **注意**：打包后为双文件分发——`firmmem-wasm-mcp.exe` + `sql-wasm.wasm`（必须放在同目录）。

## Hermes MCP 配置模板

### EXE 模式

```yaml
mcp_servers:
  firmmem-wasm:
    command: C:\Tools\HermesMCP\firmmem-wasm-mcp.exe
    cwd: C:\Tools\HermesMCP
    timeout: 6000
    auto_start: true
    auto_restart: true
```

### 源码模式

```yaml
mcp_servers:
  firmmem-wasm:
    command: C:\Program Files\nodejs\node.exe
    args:
      - C:\Tools\HermesMCP\src\index.js
    cwd: C:\Tools\HermesMCP\src
    timeout: 6000
    auto_start: true
    auto_restart: true
```

## 9 个 MCP 工具

| 工具 | 功能 | 修复状态 |
|------|------|---------|
| `write_core_fact` | 写入记忆到指定层级 | — |
| `frm_recall_top` | 六维加权召回，带 score | — |
| `search_memory` | 模糊检索（无 score） | ✅ 委托 frmRecallTop |
| `read_recent_memory` | 读取近期记忆 | ✅ 委托 frmRecallTop |
| `update_memory` | 更新指定字段 | — |
| `delete_memory` | 删除记忆 | — |
| `memory_decay_all` | 全库遗忘衰减 | — |
| `archive_low_score_memory` | 低分归档（完整分层报告） | ✅ 防 UNIQUE 冲突 + 分层统计 |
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

## 已知限制

1. **exe 双文件依赖**：pkg 打包后必须将 `sql-wasm.wasm`（653KB）放置在 exe 同级目录。
2. **四库独立自增 ID**：各层独立自增主键，跨层迁移可能 ID 碰撞。长期方案：全局 UUID。
3. **archive 惰性创建**：archive.db 在首次归档时自动生成。
4. **`nul` 残留文件**：Windows 保留文件名冲突可能产生 0B `nul` 文件，属系统行为，不影响运行。

## 全功能测试清单

```json
// 写入 — timber（锁定）/ flash（解锁）
write_core_fact(layer=timber, is_locked=true)
write_core_fact(layer=flash,  is_locked=false)

// 召回 + 检索
frm_recall_top(keyword, weights)
search_memory(keyword)
read_recent_memory(namespace, limit)

// 更新 + 衰减
update_memory(id, tags)
memory_decay_all(sessionRound)

// 归档（验证锁定记录不迁移、低分自动归档、报告结构完整）
archive_low_score_memory(threshold, sessionRound, weights)

// 删除
delete_memory(id)
```

## 仓库

| 条目 | 内容 |
|------|------|
| 仓库地址 | https://github.com/jiayoupengpeng/firmmem-server-ts |
| 当前分支 | `main`（已包含 WASM 发行版） |
| 基线版本 | `v1.0-stable`（better-sqlite3 版） |
| 当前版本 | `main`（sql.js WASM 版 + 跨平台支持） |

---

## 跨平台部署

### 目录数据位置

| 平台 | 数据目录 |
|------|---------|
| Windows | `%LOCALAPPDATA%\hermes\memories\` |
| Linux | `~/.local/share/hermes/memories/` （或 `$XDG_DATA_HOME/hermes/memories/`） |
| macOS | `~/.local/share/hermes/memories/` |
| Docker | 映射卷 `firmmem-data:/root/.local/share/hermes/memories` |

### Linux 部署（原生 Node.js）

```bash
# 安装依赖
npm install

# 启动 MCP 服务
node index.js

# 测试连接
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | node index.js
```

### Docker 部署

**构建：**
```bash
docker compose build
```

**启动容器：**
```bash
docker compose up -d
```

**验证 WASM 加载：**
```bash
docker compose logs firmmem
# 预期输出: ls -la 显示 sql-wasm.wasm 文件存在
```

**测试 MCP 接口：**
```bash
# 初始化
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | docker exec -i firmmem-mcp node /app/index.js

# 列出工具
echo '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' | docker exec -i firmmem-mcp node /app/index.js
```

**Hermes 配置接入 Docker 版：**
```yaml
mcp_servers:
  firmmem-docker:
    command: docker exec -i firmmem-mcp node /app/index.js
    timeout: 6000
```

**停止：**
```bash
docker compose down
```

### 数据持久化

Docker 部署使用命名卷 `firmmem-data` 持久化记忆数据库：
```bash
# 卷位置（Linux）
/var/lib/docker/volumes/firmmem-server-ts_firmmem-data/_data/
```

如需备份数据：
```bash
docker run --rm -v firmmem-data:/data -v $(pwd):/backup alpine tar czf /backup/firmmem-backup.tar.gz -C /data .
```
