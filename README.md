# deepstay｜BYOK AI 聊天应用

[简体中文](README.zh-CN.md) · [Releases](https://github.com/Dingh0208/deepstay/releases)

Deepstay 是面向 Web 和 Android 的 AI 聊天应用。用户配置自己的 DeepSeek 或 OpenAI-compatible API 服务，应用直接连接所选服务；项目本身不提供账号系统、聊天后端或云端历史同步。

## 项目亮点

- 支持多会话、流式回复、深度思考、消息编辑与分支、历史搜索和来源引用。
- 提供语音输入、朗读，以及 Word / PDF 等附件的解析与问答流程。
- 支持角色预设、消息收藏、单轮删除、长对话压缩和本地历史导入/导出。
- Web 与 Android 使用同一套界面和会话逻辑；Android 通过 Capacitor 打包。
- 支持多种模型 API 配置，并按服务商能力展示可用功能。

## 技术结构

- **界面与状态**：React 18、TypeScript、Zustand。
- **Web 构建**：Rspack。
- **本地数据**：IndexedDB 保存会话、角色和附件；`localStorage` 保存设置与 API Key。
- **Android**：Capacitor 7 与 Android WebView。
- **模型连接**：浏览器或 Android 客户端直接调用用户配置的模型服务；没有 deepstay 自有应用服务器。

## 开发

环境：Node.js 24+、pnpm。Android 发布还需要 JDK 21、Android SDK 35 和 Build Tools 35。

```sh
git clone https://github.com/Dingh0208/deepstay.git
cd deepstay
pnpm install --frozen-lockfile
pnpm dev
```

开发服务器默认使用 `http://localhost:8090`。

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

Android 调试和发布步骤见 [项目结构与 Android 调试指南](docs/PROJECT_STRUCTURE.md) 和 [发布说明](docs/RELEASING.md)。创建签名密钥只在首次设置时执行 `pnpm android:keystore`；后续构建使用 `pnpm android:release`。

## 数据与安全边界

会话和附件保存在当前浏览器或设备中，没有账号或云同步。卸载应用、清除存储或更换浏览器配置可能删除本地历史。API Key 存在浏览器或 WebView 的 `localStorage`，它不是加密密钥库。对话内容和模型发现请求会直接发送给配置的服务商；切换服务商时，历史对话文本可能随请求发往新服务商。

各项能力取决于模型服务商的 API 和账户权限。第三方服务可能不支持语音、附件、联网搜索等功能；Web 使用还受服务商跨域策略影响。

## 上游与许可证

本项目基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) 的 `5d5dd754ebc1948e977ddb880a9eb5aa25f37b4c` 衍生，保留原 MIT License；第三方依赖遵循各自许可证。deepstay 是独立应用。产品图标由产品方提供。
