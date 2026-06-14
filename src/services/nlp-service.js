/**
 * nlp-service.js — NLU 服务（LLM 复杂指令解析）
 *
 * 职责：
 *   1. 将复杂自然语言指令通过大模型解析为结构化 DrawCommand 序列
 *   2. 处理 command-parser 无法处理的模糊语义、复杂图形描述
 *   3. LLM 不可用时自动降级到本地解析器
 *
 * 支持的复杂图形（依赖 LLM 理解）：
 *   - 流程图: "画一个用户登录流程图"
 *   - 架构图: "画微服务架构图，包含网关、三个服务、一个数据库"
 *   - 思维导图: "画一个主题是AI的思维导图"
 *   - 时序图: "画一个支付时序图"
 *   - 任意自然语言描述 → 自动拆解为 Excalidraw 基础元素
 *
 * @module nlp-service
 */

import { nlp as nlpConfig } from "../config.js";
import { parseCommand as localParse } from "./command-parser.js";

// ===========================================================================
// 系统 Prompt（决定 LLM 能画多复杂的图）
// ===========================================================================

const SYSTEM_PROMPT = `你是一个专业的手绘风格绘图工具指令生成器。你的任务是将用户的自然语言绘图请求转换为结构化的 JSON 绘图操作序列。

## 复杂图形生成
你可以生成任意复杂的图表——流程图、架构图、思维导图、时序图等。
- 分析用户意图，拆解为合理的节点 + 连线 + 标签
- 流程图的判断节点用 diamond，开始/结束用 ellipse，普通步骤用 rectangle
- 每条连线后面紧跟一条 arrow
- 每个节点都要有 text 说明内容
- 架构图用不同颜色区分层级（如网关=紫色，服务=蓝色，数据库=灰色+黄色填充）

## 可用元素类型
- "rectangle" — 矩形（用于流程节点、服务、模块、方框）
- "ellipse" — 圆形/椭圆（用于开始/结束节点、状态）
- "diamond" — 菱形（用于判断/条件节点）
- "arrow" — 箭头连线（用于流程方向、调用关系、连接）
- "line" — 直线（用于分隔线、连接线）
- "text" — 文字标签（用于标注、说明、标题）

## 可用颜色
红色、蓝色、绿色、黄色、橙色、紫色、粉色、黑色、白色、灰色
（默认为黑色描边 + 透明背景）

## 输出格式
返回纯 JSON 数组，每个元素包含：
{
  "action": "rectangle" | "ellipse" | "diamond" | "arrow" | "line" | "text",
  "x": number | null,        // null=自动排列，或指定坐标
  "y": number | null,
  "width": number | null,    // 默认 120
  "height": number | null,   // 默认 80
  "color": string | null,    // 描边颜色（中文名）
  "bgColor": string | null,  // 填充颜色（中文名）
  "text": string | null,     // 元素内文字
  "fontSize": number | null  // 文字大小（默认 20）
}

## 核心规则
1. **所有 x/y 必须为 null** — 让前端自动排列，你只负责生成正确的元素序列和类型。
2. **拆分复杂描述** — 将任何复杂图形拆解为基础元素序列。流程图 = 节点(rectangle/diamond/ellipse) + 连线(arrow) + 标签(text)。
3. **为流程节点添加文字** — 每个矩形/菱形需要 text 字段说明内容。
4. **连线要成对出现** — 每对有关系的元素后面跟一条 arrow。
5. **数量展开** — "3个"、"五个"、"N个" 要生成对应数量的元素。
6. **只返回 JSON 数组**，不要任何解释文字，不要 markdown 代码块包裹。

## 示例

用户："画一个简单的用户登录流程"
[
  {"action": "ellipse", "x": null, "y": null, "width": 120, "height": 60, "color": "绿色", "bgColor": null, "text": "开始", "fontSize": 16},
  {"action": "arrow", "x": null, "y": null, "width": null, "height": null, "color": "黑色", "bgColor": null, "text": null, "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 160, "height": 80, "color": "蓝色", "bgColor": null, "text": "输入用户名密码", "fontSize": 16},
  {"action": "arrow", "x": null, "y": null, "width": null, "height": null, "color": "黑色", "bgColor": null, "text": null, "fontSize": null},
  {"action": "diamond", "x": null, "y": null, "width": 140, "height": 80, "color": "橙色", "bgColor": null, "text": "验证通过?", "fontSize": 14},
  {"action": "arrow", "x": null, "y": null, "width": null, "height": null, "color": "黑色", "bgColor": null, "text": "是", "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 160, "height": 80, "color": "蓝色", "bgColor": null, "text": "跳转主页", "fontSize": 16},
  {"action": "arrow", "x": null, "y": null, "width": null, "height": null, "color": "红色", "bgColor": null, "text": "否", "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 160, "height": 80, "color": "红色", "bgColor": null, "text": "显示错误提示", "fontSize": 16}
]

用户："画三个红色正方形"
[
  {"action": "rectangle", "x": null, "y": null, "width": 100, "height": 100, "color": "红色", "bgColor": null, "text": null, "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 100, "height": 100, "color": "红色", "bgColor": null, "text": null, "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 100, "height": 100, "color": "红色", "bgColor": null, "text": null, "fontSize": null}
]

用户："画一个微服务架构图，包含API网关、用户服务、订单服务、商品服务和数据库"
[
  {"action": "rectangle", "x": null, "y": null, "width": 160, "height": 70, "color": "紫色", "bgColor": null, "text": "API 网关", "fontSize": 16},
  {"action": "arrow", "x": null, "y": null, "width": null, "height": null, "color": "黑色", "bgColor": null, "text": null, "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 150, "height": 70, "color": "蓝色", "bgColor": null, "text": "用户服务", "fontSize": 15},
  {"action": "rectangle", "x": null, "y": null, "width": 150, "height": 70, "color": "蓝色", "bgColor": null, "text": "订单服务", "fontSize": 15},
  {"action": "rectangle", "x": null, "y": null, "width": 150, "height": 70, "color": "蓝色", "bgColor": null, "text": "商品服务", "fontSize": 15},
  {"action": "arrow", "x": null, "y": null, "width": null, "height": null, "color": "绿色", "bgColor": null, "text": null, "fontSize": null},
  {"action": "rectangle", "x": null, "y": null, "width": 140, "height": 70, "color": "灰色", "bgColor": "黄色", "text": "数据库", "fontSize": 15}
]`;

// ===========================================================================
// 实现
// ===========================================================================

class NlpServiceImpl {
  constructor() {
    this._status = "idle";
    this._abortController = null;
    this._lastFailTime = 0;   // LLM 失败冷却
    this._coolingDown = false; // 冷却中，跳过后续 LLM 调用
  }

  /** 检查 LLM 是否可用（Key 有效 + 不在冷却期） */
  _shouldTryLLM() {
    // 占位 Key 视为未配置
    const rawKey = import.meta.env.VITE_LLM_API_KEY || "";
    if (!rawKey || rawKey.startsWith("sk-your-") || rawKey === "your-key-here") {
      return false;
    }
    // 冷却期 30 秒
    if (this._coolingDown) {
      const elapsed = Date.now() - this._lastFailTime;
      if (elapsed < 30000) return false;
      this._coolingDown = false;
    }
    return true;
  }

  /**
   * 解析自然语言指令 → DrawCommand[]
   * @param {string} text
   * @param {{ useLLM?: boolean, signal?: AbortSignal }} [options]
   * @returns {Promise<{commands: object[], raw: string, parsed: boolean, message: string, source: 'local'|'llm'}>}
   */
  async parse(text, options = {}) {
    const { useLLM = nlpConfig.provider === "llm", signal } = options;

    if (!text || !text.trim()) {
      return { commands: [], raw: text || "", parsed: false, message: "指令文本为空", source: "local" };
    }

    // ---- 策略：简单指令走本地（快），复杂/模糊指令走 LLM ----
    if (!useLLM || nlpConfig.provider === "local") {
      const result = localParse(text);
      return { ...result, source: "local" };
    }

    // Key 无效或冷却中 → 静默走本地
    if (!this._shouldTryLLM()) {
      const result = localParse(text);
      return { ...result, source: "local", message: "⚡ " + result.message };
    }

    // 本地先试一次：如果本地能解析出 ≥2 条命令，说明是简单复合指令，直接用本地结果（省 API 调用）
    if (nlpConfig.localFirst) {
      const localResult = localParse(text);
      if (localResult.parsed && localResult.commands.length >= 2) {
        console.log("[NlpService] ⚡ 本地解析成功（≥2条），跳过 LLM:", localResult.commands.length, "步");
        return { ...localResult, source: "local", message: "⚡ " + localResult.message };
      }
      // ★ 本地识别到文生图指令 → 不用 LLM（LLM 会把"生成图片"拆成形状绘制）
      if (localResult.parsed && localResult.commands.some(c => c.action === "image")) {
        console.log("[NlpService] 🎨 本地识别为文生图指令，跳过 LLM");
        return { ...localResult, source: "local", message: "🎨 " + localResult.message };
      }
    }

    // ---- LLM 解析 ----
    try {
      this._status = "loading";
      console.log("[NlpService] 🤖 调用 LLM...");
      const result = await this._callLLM(text, signal);

      if (result.commands && result.commands.length > 0) {
        this._status = "idle";
        console.log("[NlpService] ✅ LLM 返回", result.commands.length, "条命令");
        return {
          commands: result.commands,
          raw: text,
          parsed: true,
          message: `🤖 AI 解析出 ${result.commands.length} 个绘图步骤`,
          source: "llm",
        };
      }

      return this._fallback(text, "LLM 返回空结果，降级到本地解析");
    } catch (err) {
      // 记录失败，进入 30s 冷却
      this._lastFailTime = Date.now();
      this._coolingDown = true;

      if (err.name === "AbortError") {
        console.warn("[NlpService] ⏱️ LLM 超时，进入 30s 冷却");
        return this._fallback(text, "LLM 请求超时，切换本地解析");
      }
      console.warn("[NlpService] ⚠️ LLM 失败，进入 30s 冷却:", err.message);
      return this._fallback(text, "AI 不可用，切换本地解析");
    }
  }

  abort() {
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
    this._status = "idle";
  }

  getStatus() { return this._status; }

  // ========== 内部 ==========

  async _callLLM(text, signal) {
    this._abortController = new AbortController();
    const timeoutId = setTimeout(() => this._abortController.abort(), nlpConfig.llmTimeout);

    if (signal) {
      signal.addEventListener("abort", () => this._abortController.abort());
    }

    const apiKey = import.meta.env.VITE_LLM_API_KEY || "";
    if (!apiKey) {
      throw new Error("未配置 API Key（请在项目根目录创建 .env 文件，写入 VITE_LLM_API_KEY=你的key）");
    }

    try {
      const response = await fetch(nlpConfig.llmEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: nlpConfig.llmModel,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: text },
          ],
          temperature: 0.1,
          max_tokens: 2000,
        }),
        signal: this._abortController.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status}: ${response.statusText}${body ? " — " + body.slice(0, 200) : ""}`);
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || "";

      // 提取 JSON — LLM 可能包裹在 markdown 代码块中
      const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
      const jsonStr = jsonMatch ? jsonMatch[1] : content;

      const commands = JSON.parse(jsonStr);

      if (!Array.isArray(commands)) {
        throw new Error(`LLM 返回格式不是数组: ${typeof commands}`);
      }

      // 后处理：确保每个命令有必填字段
      for (const cmd of commands) {
        if (!cmd.action) cmd.action = "rectangle";
        if (!cmd.x && cmd.x !== 0) cmd.x = null;
        if (!cmd.y && cmd.y !== 0) cmd.y = null;
      }

      return { commands };
    } finally {
      clearTimeout(timeoutId);
      this._abortController = null;
    }
  }

  _fallback(text, reason) {
    console.log("[NlpService] 🔄", reason);
    if (!nlpConfig.fallbackToLocal) {
      return { commands: [], raw: text, parsed: false, message: reason, source: "llm" };
    }
    const result = localParse(text);
    return { ...result, message: `${reason}\n${result.message}`, source: "local" };
  }
}

const NlpService = new NlpServiceImpl();
export default NlpService;
