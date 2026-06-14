# 🎙️ Voice Drawing Tool — 纯语音控制绘图工具

> **不需要鼠标和键盘，只用说话就能完成完整的绘图创作。**

基于 [Excalidraw](https://excalidraw.com) 手绘风格白板引擎，通过 Web Speech API 识别中文语音指令，结合 LLM（DeepSeek V4 Pro）解析复杂图表意图。

---

## 🎬 演示视频

<p align="center">
  <a href="https://www.bilibili.com/video/BV1R6JF6CEML/" target="_blank">
    <img src="https://img.shields.io/badge/Bilibili-演示视频-00A1D6?style=for-the-badge&logo=bilibili&logoColor=white" alt="Bilibili 演示视频">
  </a>
  <br>
  <a href="https://www.bilibili.com/video/BV1R6JF6CEML/" target="_blank">
    🔗 bilibili.com/video/BV1R6JF6CEML
  </a>
</p>

---

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 启动开发服务器
npm run dev

# 3. 浏览器打开 http://localhost:3000（必须用 Chrome + localhost）
# 4. 点击麦克风按钮，说出绘图指令
```

**环境要求：** Node 18+, Chrome 浏览器（语音识别需要 HTTPS 或 localhost）

---

## 语音指令参考

### 🎨 基础绘图

| 指令 | 效果 |
|------|------|
| `画一个矩形` | 画一个矩形 |
| `画红色的圆` | 画红色圆形 |
| `画蓝色菱形` | 画蓝色菱形 |
| `画一个箭头` | 画箭头 |
| `画一条直线` | 画直线 |
| `写Hello World` | 添加文字 |
| `画红色矩形背景蓝色` | 描边红 + 填充蓝 |

### 🔢 复合指令

| 指令 | 效果 |
|------|------|
| `画三个蓝色矩形排成一行` | 3 个蓝色矩形水平排列 |
| `画矩形和圆用箭头连接` | 形状间自动插入箭头 |
| `画大的矩形` | 200×140 大尺寸 |
| `宽200高100` | 精确尺寸 |
| `在(300,200)画一个矩形` | 指定坐标 |

### ✏️ 编辑操作

| 指令 | 效果 |
|------|------|
| `选中那个红色矩形` | 按颜色/类型选中元素 |
| `选第一个圆` | 按序号选中 |
| `改成蓝色` | 修改选中元素颜色 |
| `放大` / `缩小` | 调整元素大小 |
| `移到右边` / `移到右下角` | 移动元素位置 |
| `复制` | 复制选中元素 |

### 📐 对齐与分布

| 指令 | 效果 |
|------|------|
| `左对齐` / `右对齐` | 左/右边缘对齐 |
| `水平居中` / `垂直居中` | 居中对齐 |
| `等距分布` / `横向分布` | 等间距排列 |

### 🔲 层级与分组

| 指令 | 效果 |
|------|------|
| `置顶` / `置底` | 移到最上/最下层 |
| `上移一层` / `下移一层` | 移动一层 |
| `组成一组` / `取消分组` | 分组/解组 |

### 🎯 批量操作

| 指令 | 效果 |
|------|------|
| `把所有圆形改成蓝色` | 批量改描边色 |
| `把所有矩形填充黄色` | 批量改填充色 |
| `边框加粗` / `透明度50%` | 修改样式 |

### 🔍 视图与文件

| 指令 | 效果 |
|------|------|
| `放大画布` / `缩小画布` | 缩放视图 |
| `重置视图` | 还原100% |
| `保存` | Ctrl+S 导出 JSON |
| `导出PNG` / `导出JSON` | 导出文件 |
| `加载` / `导入` | Ctrl+O 打开文件 |

### 🎤 语音控制

| 指令 | 效果 |
|------|------|
| `开始语音` / `开始画图` | 唤醒语音控制 |
| `停止语音` / `暂停语音` | 休眠语音控制 |
| `帮助` / `你能做什么` | 语音播报指令列表 |

### 🤖 AI 高级（LLM）

| 指令 | 效果 |
|------|------|
| `画一个用户登录流程图` | AI 解析→生成完整流程图 |
| `画微服务架构图，包含网关、三个服务和数据库` | AI 拆解→架构图 |
| `画一个三节点流程图，箭头连接` | AI 生成→带连线的流程图 |
| `生成一张二次元少女` | AI 文生图→插入画布 |

---

## 架构

```
语音输入 → SpeechRecognitionService (Web Speech API)
    → command-parser (本地规则匹配) / nlp-service (LLM 增强)
    → DrawCommand[] → DrawingService / EditingService
    → Excalidraw API → 画布更新
    → SpeechSynthesisService → TTS 语音反馈
    → ContextService → 会话状态持久化
```

| 模块 | 职责 |
|------|------|
| `SpeechRecognitionService` | 封装 Web Speech API，流式识别 + 多候选 + 错误降级 |
| `SpeechSynthesisService` | TTS 语音反馈，队列管理 + 中文女声优选 |
| `command-parser` | 本地 N LU：形状/颜色/数量/布局/连线/编辑/批量 |
| `nlp-service` | LLM 解析：流程图/架构图/思维导图等复杂图表 |
| `DrawingService` | 绘图引擎接口隔离，DrawCommand → Excalidraw 元素 |
| `EditingService` | 编辑操作：对齐/分布/层级/分组/批量修改 |
| `ContextService` | 会话上下文：选中跟踪/指代消解/元素记忆 |
| `ImageGenService` | AI 文生图（Agnes Image 2.1 Flash） |
| `useVoiceDraw` | 核心编排 Hook：语音→解析→执行→反馈 全链路 |

---

## 配置

所有参数集中在 `src/config.js`：

```js
speech.lang = "zh-CN"           // 识别语言
speech.silenceTimeout = 30000   // 静默超时

nlp.provider = "llm"            // "local" | "llm"
nlp.llmModel = "deepseek/deepseek-v4-pro"

imageGen.defaultModel = "agnes-image-2.1-flash"

tts.enabled = true              // TTS 语音反馈开关
tts.rate = 1.0                  // 语速

drawing.elementSpacing = 50     // 元素间距
```

LLM API Key 在 `.env` 文件中配置（已提供 `.env.example` 模板）。

---

## 测试

```bash
npm test          # 运行 37 个单元测试
npm run test:watch  # 监听模式
```

覆盖：数字提取、基础形状、操作指令、颜色修饰、数量展开、布局方向、连线、复合拆分、错误边界、API 契约。

---

## 技术特性

- **接口隔离** — 语音识别/绘图引擎可替换，不绑定具体实现
- **三级降级** — 语音→文本，LLM→本地，连续失败 3 次自动切换
- **流式识别** — `interimResults` 实时显示语音文本
- **多候选** — `maxAlternatives: 3` 提升识别容错
- **自动保存** — localStorage 持久化画布 + 历史快照，刷新不丢失
- **全配置化** — 60+ 参数集中在 config.js
- **TTS 反馈** — 执行结果/错误/帮助 全程语音播报

---

## 已知局限

- Chrome Web Speech API 需要网络连接
- 中文短指令识别精度约 70-85%，长句可达 90%+
- "画一只猫"等自由绘制超出 Excalidraw 基础形状能力
- 连续对话上下文仅支持单轮指代（"它"/"那个"）

---

## License

MIT
