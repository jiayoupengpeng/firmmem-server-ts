import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerAllTools } from "./tools/memoryTools.js";
import fs from "fs";
import path from "path";

// FRM全局权重默认值
let globalWeights = {
  w_r: 1.2,
  w_f: 0.9,
  w_m: 2.0,
  w_rel: 1.1,
  w_s: 1.5,
  w_risk: 3.0
};

// 加载Hermes skill.md权重配置
function loadSeccWeights() {
  const skillPath = path.resolve("./skills/fireman-memory.skill.md");
  if (!fs.existsSync(skillPath)) return;
  const content = fs.readFileSync(skillPath, "utf8");
  const regMap = {
    w_r: /w_r\s*=\s*([\d\.]+)/,
    w_f: /w_f\s*=\s*([\d\.]+)/,
    w_m: /w_m\s*=\s*([\d\.]+)/,
    w_rel: /w_rel\s*=\s*([\d\.]+)/,
    w_s: /w_s\s*=\s*([\d\.]+)/,
    w_risk: /w_risk\s*=\s*([\d\.]+)/
  };
  for (const [key, reg] of Object.entries(regMap)) {
    const match = content.match(reg);
    if (match) globalWeights[key] = parseFloat(match[1]);
  }
  console.error("[FIRMMEM] 加载FRM打分权重", globalWeights);
}

const server = new McpServer({
  name: "firmmem-server-ts",
  version: "1.0.0"
});

// 注入权重给工具注册层
registerAllTools(server, globalWeights);

async function main() {
  loadSeccWeights();
  console.error("【FIRMMEM-TS】MCP进程成功启动，等待客户端initialize");
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("【FIRMMEM-TS】客户端已建立连接");
}

main().catch((err) => {
  console.error("【FIRMMEM-TS】异常崩溃：", err);
});