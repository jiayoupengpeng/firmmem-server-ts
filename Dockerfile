FROM node:20-alpine AS build

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev

FROM node:20-alpine

WORKDIR /app

# 从 build 阶段复制 node_modules（含 sql.js WASM）
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./

# 复制源码
COPY index.js schema.js ./
COPY tools/ ./tools/
COPY utils/ ./utils/

# sql.js WASM 文件位置确认（用于调试）
RUN ls -la node_modules/sql.js/dist/sql-wasm.wasm

# 提供 MCP 标准 stdio 接口
EXPOSE 3100

# MCP Server 运行在 stdio 模式，容器用 docker exec 或 MCP 客户端连接
CMD ["node", "index.js"]
