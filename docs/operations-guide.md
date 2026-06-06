# xopc 日常操作手册

> 本文档记录 xopc 开发环境的启动、配置、测试等常用操作，方便自行操作。

## 1. 环境概览

| 项目 | 值 |
|------|------|
| 项目路径 | `/Users/hamburger/Documents/code/workspace/opensource/xopc` |
| 状态目录 | `.xopc-state/`（项目根目录下） |
| Node 版本 | v22+ (nvm) |
| 包管理器 | pnpm |
| Git 分支 | `dev/hamburger-copilot` |
| Origin | `https://github.com/xutruth/xopc.git` |
| Upstream | `https://github.com/xopcai/xopc.git` |

## 2. 启动 Gateway

Gateway 是核心后端服务，暴露 API 接口供 Web UI、CLI、微信/飞书通道使用。

```bash
cd /Users/hamburger/Documents/code/workspace/opensource/xopc

# 设定状态目录并启动（开发模式，热重载）
XOPC_STATE_DIR=.xopc-state pnpm dev -- gateway
```

启动成功后输出：
```
Gateway listening on http://127.0.0.1:18790
```

**后台运行（不阻塞终端）：**
```bash
XOPC_STATE_DIR=.xopc-state nohup pnpm dev -- gateway > /tmp/xopc-gateway.log 2>&1 &
echo $! > /tmp/xopc-gateway.pid
```

**停止 Gateway：**
```bash
# 方式一：直接通过 PID
kill $(cat /tmp/xopc-gateway.pid)

# 方式二：查找进程
ps aux | grep "xopc.*gateway" | grep -v grep | awk '{print $2}' | xargs kill
```

## 3. 启动 Web UI

Web UI 是基于 Vite + React 的前端，通过代理连接 Gateway API。

```bash
cd /Users/hamburger/Documents/code/workspace/opensource/xopc/web

pnpm dev
```

启动后访问：
```
http://localhost:3000/?token=2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754
```

> **注意：** URL 中的 `token` 参数是 Gateway 认证令牌，在 `.xopc-state/xopc.json` 的 `gateway.auth.token` 字段中定义。

## 4. 配置文件说明

### 4.1 核心配置：`.xopc-state/xopc.json`

| 配置项 | 说明 |
|--------|------|
| `agents.defaults.model.primary` | 默认 LLM 模型（当前: `dashscope-llm/deepseek-v4-flash`）|
| `agents.list[]` | Agent 列表（main, coder, writer, researcher 等）|
| `channels.weixin` | 微信通道配置 |
| `channels.telegram` | Telegram 通道配置（当前禁用）|
| `gateway.auth.token` | API 认证令牌 |
| `gateway.port` | Gateway 监听端口（默认 18790）|

### 4.2 模型配置：`.xopc-state/models.json`

定义自定义 LLM 提供商和模型。当前已配置：

- `dashscope-llm/deepseek-v4-flash` — 快速推理，性价比高
- `dashscope-llm/deepseek-r1` — 推理增强模型

修改后需重启 Gateway 生效。

### 4.3 Agent 配置：`.xopc-state/agents/{agentId}/`

每个 Agent 的目录结构：
```
agents/main/
├── agent/
│   └── agent.json          # Agent 配置（模型、温度等）
├── profile/
│   ├── IDENTITY.md         # 身份定义
│   ├── SOUL.md             # 性格/灵魂
│   ├── USER.md             # 用户描述
│   └── MEMORY.md           # 长期记忆
└── workspace/              # Agent 工作区（文件操作沙箱）
```

## 5. API 测试

### 5.1 检查配置
```bash
curl -s http://127.0.0.1:18790/api/config \
  -H "Authorization: Bearer 2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754" \
  | python3 -m json.tool
```

### 5.2 查看可用模型
```bash
curl -s http://127.0.0.1:18790/api/models \
  -H "Authorization: Bearer 2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754" \
  | python3 -m json.tool
```

### 5.3 发送消息测试
```bash
curl -s http://127.0.0.1:18790/api/agent \
  -H "Authorization: Bearer 2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754" \
  -H "Content-Type: application/json" \
  -d '{"agentId":"main","message":"你好，测试一下"}' \
  | python3 -m json.tool
```

### 5.4 指定 Agent 对话
```bash
# 和 coder agent 对话
curl -s http://127.0.0.1:18790/api/agent \
  -H "Authorization: Bearer 2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754" \
  -H "Content-Type: application/json" \
  -d '{"agentId":"coder","message":"帮我写一个快排"}' \
  | python3 -m json.tool
```

## 6. 模型切换

### 临时切换默认模型

编辑 `.xopc-state/xopc.json`：
```json
{
  "agents": {
    "defaults": {
      "model": {
        "primary": "dashscope-llm/deepseek-r1"
      }
    }
  }
}
```

重启 Gateway 生效。

### 添加新模型提供商

编辑 `.xopc-state/models.json`，在 `providers` 中新增：
```json
{
  "providers": {
    "my-new-provider": {
      "baseUrl": "https://api.example.com/v1",
      "apiKey": "sk-xxx",
      "api": "openai-completions",
      "models": [
        {
          "id": "model-name",
          "name": "显示名称",
          "reasoning": false,
          "input": ["text"],
          "contextWindow": 128000,
          "maxTokens": 8192,
          "cost": { "input": 1, "output": 3 }
        }
      ]
    }
  }
}
```

## 7. 开发工作流

### 7.1 常用命令

```bash
# 类型检查
pnpm typecheck

# 运行测试
pnpm test

# 构建项目
pnpm build

# 仅构建 Web UI
pnpm build:web

# Lint 检查
pnpm lint
```

### 7.2 同步上游更新

```bash
git fetch upstream
git merge upstream/main
# 解决冲突后
git push origin dev/hamburger-copilot
```

### 7.3 创建开发分支

```bash
# 从当前开发分支创建功能分支
git checkout -b feature/proxy-agent dev/hamburger-copilot
```

## 8. 日志与调试

### 查看 Gateway 日志

如果用 nohup 启动：
```bash
tail -f /tmp/xopc-gateway.log
```

如果在前台运行，日志直接输出到终端。

### 查看 Agent 对话历史

对话存储在状态目录中：
```bash
ls .xopc-state/agents/main/sessions/
```

### 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `XOPC_STATE_DIR` | 状态目录路径 | `~/.xopc` |
| `XOPC_LOG_LEVEL` | 日志级别 | `info` |
| `NODE_ENV` | 运行环境 | `development` |

## 9. 常见问题

### Q: 启动时报端口占用

```bash
# 查找占用 18790 端口的进程
lsof -i :18790
# 杀掉对应进程
kill <PID>
```

### Q: API 返回 Unauthorized

检查 token 是否正确：
```bash
grep -o '"token":"[^"]*"' .xopc-state/xopc.json
```

### Q: 模型调用失败

1. 检查 `.xopc-state/models.json` 中的 `apiKey` 是否有效
2. 检查网络是否能访问 `dashscope.aliyuncs.com`：
   ```bash
   curl -I https://dashscope.aliyuncs.com/compatible-mode/v1/models
   ```

### Q: Web UI 白屏

1. 确认 Gateway 在运行
2. 确认 Web UI 启动时 Gateway 端口正确（查看 `web/vite.config.ts` 中的 proxy 配置）
3. 清理缓存：
   ```bash
   cd web && rm -rf node_modules/.vite && pnpm dev
   ```

## 10. 快速启动脚本

可以将以下内容保存为 `start.sh` 放在项目根目录：

```bash
#!/bin/bash
cd "$(dirname "$0")"

echo "Starting xopc Gateway..."
XOPC_STATE_DIR=.xopc-state pnpm dev -- gateway &
GATEWAY_PID=$!

sleep 3

echo "Starting Web UI..."
cd web && pnpm dev &
WEBUI_PID=$!

echo ""
echo "=== xopc 已启动 ==="
echo "Gateway: http://127.0.0.1:18790"
echo "Web UI:  http://localhost:3000/?token=2112a4516a214aa4a65a34ae8dcede099bc67ab07f9c5754"
echo ""
echo "停止: kill $GATEWAY_PID $WEBUI_PID"

wait
```
