/**
 * DrawingService.js — 画布操作服务（接口隔离层）
 *
 * 职责：
 *   1. 封装所有对 Excalidraw API 的调用
 *   2. DrawCommand → Excalidraw element skeleton → convertToExcalidrawElements → updateScene
 *   3. 批量操作、撤销回退、元素查询
 *
 * 关键修复（Day 3）：
 *   - 使用 convertToExcalidrawElements + CaptureUpdateAction 创建合法元素
 *   - 每一步都有 console 日志，方便排查
 *
 * @module DrawingService
 */

import { drawing as drawingConfig, imageGen as imgGenConfig } from "../config.js";

// Excalidraw 内部工具（通过 workspace 解析，无需手动 alias）
import { CaptureUpdateAction, convertToExcalidrawElements } from "@excalidraw/excalidraw";

// 文生图服务（前端侧）
import ImageGenService from "./ImageGenService.js";
import PromptEnhancerService from "./PromptEnhancerService.js";
import EditingService from "./editing-service.js";
import ContextService from "./context-service.js";

// ---------------------------------------------------------------------------
// 颜色映射
// ---------------------------------------------------------------------------

const COLOR_MAP = {
  红色: "#e03131", 红: "#e03131",
  蓝色: "#1971c2", 蓝: "#1971c2",
  绿色: "#2f9e44", 绿: "#2f9e44",
  黄色: "#f08c00", 黄: "#f08c00",
  橙色: "#e8590c", 橙: "#e8590c",
  紫色: "#7048e8", 紫: "#7048e8",
  粉色: "#d6336c", 粉: "#d6336c",
  黑色: "#1e1e1e", 黑: "#1e1e1e",
  白色: "#ffffff", 白: "#ffffff",
  灰色: "#868e96", 灰: "#868e96",
  透明: "transparent",
};

export function resolveColor(name) {
  if (!name) return null;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(name)) return name;
  if (name === "transparent" || name === "透明") return "transparent";
  return COLOR_MAP[name] || null;
}

// ---------------------------------------------------------------------------
// 实现
// ---------------------------------------------------------------------------

class DrawingServiceImpl {
  constructor() {
    this._api = null;
    this._interceptors = [];
    this._commandHistory = [];
    this._lastPosition = { x: 100, y: 100 };
    this._elementCount = 0;
    /** LLM 箭头自动连接：记录最近放置的元素位置 */
    this._recentElements = [];
  }

  // ========== 初始化 ==========

  bind(api) {
    this._api = api;
    EditingService.bind(api);
    console.log("[DrawingService] ✅ 已绑定 Excalidraw API + EditingService, api.id =", api?.id);
  }

  isReady() {
    const ready = this._api !== null && !this._api.isDestroyed;
    console.log("[DrawingService] isReady() =", ready, "api:", !!this._api);
    return ready;
  }

  // ========== 核心绘图接口 ==========

  async execute(command) {
    console.log("[DrawingService] 🎯 execute() 收到指令:", JSON.stringify(command));

    if (!this.isReady()) {
      console.error("[DrawingService] ❌ 引擎未就绪，放弃执行");
      return { success: false, error: "画布引擎未就绪" };
    }

    try {
      for (const interceptor of this._interceptors) {
        if (interceptor(command) === false) {
          console.warn("[DrawingService] ⛔ 拦截器阻止");
          return { success: false, error: "指令被拦截器阻止" };
        }
      }

      const validation = this._validate(command);
      if (!validation.valid) {
        console.warn("[DrawingService] ⚠️ 参数校验失败:", validation.error);
        return { success: false, error: validation.error };
      }

      console.log("[DrawingService] ✅ 校验通过，开始分发...");
      const result = await this._dispatch(command);
      console.log("[DrawingService] 📦 dispatch 结果:", JSON.stringify({ success: result.success, elementId: result.elementId, error: result.error }));

      if (result.success) {
        this._commandHistory.push({ command, timestamp: Date.now() });
        if (this._commandHistory.length > 100) this._commandHistory.shift();
      }

      return result;
    } catch (err) {
      console.error("[DrawingService] 💥 执行异常:", err.stack || err);
      return { success: false, error: `执行异常: ${err.message}` };
    }
  }

  async executeBatch(commands) {
    console.log("[DrawingService] 🔁 executeBatch: 共", commands.length, "条指令");
    const results = [];
    for (let i = 0; i < commands.length; i++) {
      console.log(`[DrawingService]   执行第 ${i + 1}/${commands.length} 条...`);
      results.push(await this.execute(commands[i]));
    }
    const allOk = results.every((r) => r.success);
    console.log("[DrawingService] 🔁 批量结果:", allOk ? "全部成功" : "有失败项", results.map(r => r.success));
    return { success: allOk, results };
  }

  // ========== 视图操作 ==========

  undo() {
    if (!this.isReady()) return { success: false };
    this._commandHistory.pop();
    document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "z", bubbles: true }));
    return { success: true };
  }

  getElements() {
    if (!this.isReady()) return [];
    return this._api.getSceneElements();
  }

  _exportImage() {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };
    try {
      const elements = this._api.getSceneElements();
      if (elements.length === 0) {
        return { success: false, error: "画布为空，请先绘制内容" };
      }
      // 触发 Excalidraw 内置图片导出快捷键
      document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, key: "p", bubbles: true }));
      console.log(`[DrawingService] 🖼️ exportPNG: ${elements.length} 个元素`);
      return { success: true };
    } catch (e) {
      return { success: false, error: `导出失败: ${e.message}` };
    }
  }

  resetCounter() {
    this._elementCount = 0;
    this._commandHistory = [];
    this._lastPosition = { x: 100, y: 100 };
    this._recentElements = [];
    ContextService.reset();
  }

  addInterceptor(fn) { this._interceptors.push(fn); }

  // ========== 内部方法 ==========

  _validate(command) {
    const { action, text } = command;
    const noPos = ["delete", "undo", "redo", "clear", "selectAll", "export", "image"];
    if (noPos.includes(action)) return { valid: true };
    if ((action === "text" || action === "image") && (!text || !text.trim()))
      return { valid: false, error: action === "image" ? "图片描述不能为空" : "文字内容不能为空" };
    return { valid: true };
  }

  async _dispatch(command) {
    const { action, x, y, width, height, color, bgColor, text, fontSize } = command;

    const resolvedColor = resolveColor(color) || drawingConfig.defaultStrokeColor;
    const resolvedBg = resolveColor(bgColor) || drawingConfig.defaultBackgroundColor;

    // arrow/line: 无坐标时自动连接最近两个形状
    if ((action === "arrow" || action === "line") && x == null && this._recentElements.length >= 2) {
      const from = this._recentElements[this._recentElements.length - 2];
      const to   = this._recentElements[this._recentElements.length - 1];
      console.log(`[DrawingService] 🔗 自动连线: ${from.id.slice(0,8)} → ${to.id.slice(0,8)}`);
      return this._drawLinearBetween(action, from, to, resolvedColor);
    }

    const posX = x ?? this._lastPosition.x;
    const posY = y ?? this._lastPosition.y;
    const elemWidth = width ?? 120;
    const elemHeight = height ?? 80;

    console.log(`[DrawingService] 🖌️ _dispatch: action=${action} pos=(${posX},${posY}) size=${elemWidth}x${elemHeight} color=${resolvedColor} bg=${resolvedBg}`);

    switch (action) {
      case "rectangle":
      case "ellipse":
      case "diamond":
        return this._drawShape(action, posX, posY, elemWidth, elemHeight, resolvedColor, resolvedBg);

      case "arrow":
      case "line":
        return this._drawLinear(action, posX, posY, elemWidth, elemHeight, resolvedColor);

      case "text":
        return this._drawText(posX, posY, text || "", fontSize || drawingConfig.defaultFontSize, resolvedColor);

      case "undo": return this.undo();
      case "redo":
        document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, key: "z", bubbles: true }));
        return { success: true };
      case "selectAll":
        document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "a", bubbles: true }));
        return { success: true };
      case "clear":
        this._api.updateScene({ elements: [], appState: { selectedElementIds: {}, selectedGroupIds: {} } });
        this._api.refresh();
        this.resetCounter();
        return { success: true };
      case "image":
        return await this._generateAndInsertImage(command);

      case "save":
        // 触发 Excalidraw 内置保存（Ctrl+S → JSON 文件）
        document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "s", bubbles: true }));
        console.log("[DrawingService] 💾 save: 触发 Ctrl+S");
        return { success: true };

      case "exportPNG":
        return this._exportImage();

      case "exportJSON":
        // 触发 Excalidraw 的 JSON 导出
        document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, key: "e", bubbles: true }));
        console.log("[DrawingService] 📄 exportJSON: 触发 JSON 导出");
        return { success: true };

      case "load":
        document.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "o", bubbles: true }));
        console.log("[DrawingService] 📂 load: 触发 Ctrl+O");
        return { success: true };

      case "delete":
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
        return { success: true };

      // ---- P1-P2 新增编辑指令 ----
      case "align":
        return EditingService.align(command.align);
      case "distribute":
        return EditingService.distribute(command.direction);
      case "reorder":
        return EditingService.reorder(command.layer);
      case "duplicate":
        return EditingService.duplicate();
      case "group":
        return EditingService.group();
      case "ungroup":
        return EditingService.ungroup();
      case "batchModify":
        return EditingService.batchModify(command.props, command.filter);
      case "modify": {
        // 单个元素属性修改（对选中/最近元素）
        const targetId = ContextService.getSelected();
        const elements = this._api.getSceneElements();
        const target = targetId
          ? elements.find(e => e.id === targetId)
          : elements.filter(e => e.type !== "arrow" && e.type !== "line" && !e.isDeleted).pop();
        if (!target) return { success: false, error: '没有可修改的元素，请先说「选中」或用「画」创建一个' };
        return EditingService.batchModify(command, {});
      }
      case "resize": {
        const rTargetId = ContextService.getSelected();
        const rElements = this._api.getSceneElements();
        const rTarget = rTargetId
          ? rElements.find(e => e.id === rTargetId)
          : rElements.filter(e => e.type !== "arrow" && e.type !== "line" && !e.isDeleted).pop();
        if (!rTarget) return { success: false, error: "没有可调整的元素" };
        const all = [...rElements];
        const idx = all.findIndex(e => e.id === rTarget.id);
        if (idx >= 0) {
          all[idx] = { ...all[idx], width: all[idx].width * command.scale, height: all[idx].height * command.scale };
          this._api.updateScene({ elements: all, appState: { selectedElementIds: { [rTarget.id]: true }, selectedGroupIds: {} } });
          this._api.refresh();
        }
        return { success: true, message: `✅ 已${command.scale > 1 ? "放大" : "缩小"}元素` };
      }
      case "move": {
        const mTargetId = ContextService.getSelected();
        const mElements = this._api.getSceneElements();
        const mTarget = mTargetId
          ? mElements.find(e => e.id === mTargetId)
          : mElements.filter(e => e.type !== "arrow" && e.type !== "line" && !e.isDeleted).pop();
        if (!mTarget) return { success: false, error: "没有可移动的元素" };
        const mAll = [...mElements];
        const mIdx = mAll.findIndex(e => e.id === mTarget.id);
        if (mIdx >= 0) {
          if (command.x !== undefined) mAll[mIdx] = { ...mAll[mIdx], x: command.x };
          if (command.y !== undefined) mAll[mIdx] = { ...mAll[mIdx], y: command.y };
          this._api.updateScene({ elements: mAll, appState: { selectedElementIds: { [mTarget.id]: true }, selectedGroupIds: {} } });
          this._api.refresh();
        }
        return { success: true, message: "✅ 已移动元素" };
      }
      case "select": {
        const elements = this._api.getSceneElements();
        const target = ContextService.resolveReference(command.ref, elements);
        if (!target) return { success: false, error: "未找到匹配的元素" };
        ContextService.setSelected(target.id);
        this._api.updateScene({
          elements,
          appState: { selectedElementIds: { [target.id]: true }, selectedGroupIds: {} },
        });
        this._api.refresh();
        const typeLabel = { rectangle: "矩形", ellipse: "圆形", diamond: "菱形", text: "文字", arrow: "箭头", line: "直线" };
        return { success: true, message: `✅ 已选中${typeLabel[target.type] || target.type}` };
      }
      case "view": {
        if (command.reset) {
          this._api.updateScene({ appState: { zoom: { value: 1 }, scrollX: 0, scrollY: 0 } });
          this._api.refresh();
          return { success: true, message: "✅ 视图已重置" };
        }
        if (command.zoom) return EditingService.zoom(command.zoom);
        return { success: false, error: "不支持的视图操作" };
      }

      default:
        return { success: false, error: `不支持的指令: ${action}` };
    }
  }

  // -----------------------------------------------------------------------
  // 形状绘制（使用 convertToExcalidrawElements）
  // -----------------------------------------------------------------------

  _drawShape(type, x, y, w, h, strokeColor, bgColor) {
    console.log(`[DrawingService] 🔷 _drawShape: type=${type} pos=(${x},${y}) ${w}x${h}`);

    // ① 构建 element skeleton
    const skeleton = {
      type,
      x, y,
      width: w,
      height: h,
      strokeColor,
      backgroundColor: bgColor,
      fillStyle: drawingConfig.defaultFillStyle,
      strokeWidth: drawingConfig.defaultStrokeWidth,
      roughness: drawingConfig.defaultRoughness,
      opacity: drawingConfig.defaultOpacity,
      strokeStyle: "solid",
      angle: 0,
      roundness: null,
    };

    console.log("[DrawingService] skeleton:", skeleton);

    // ② 通过官方工厂函数转为合法 ExcalidrawElement
    const converted = convertToExcalidrawElements([skeleton]);
    console.log("[DrawingService] converted elements:", converted.length, "个, first id:", converted[0]?.id);

    if (!converted || converted.length === 0) {
      console.error("[DrawingService] ❌ convertToExcalidrawElements 返回空数组");
      return { success: false, error: "元素转换失败" };
    }

    // ③ 拼接到现有元素列表并通过 updateScene 写入
    const existing = this._api.getSceneElements();
    const allElements = [...existing, ...converted];
    const newId = converted[0].id;

    console.log(`[DrawingService] 📝 updateScene: existing=${existing.length} + new=1 → total=${allElements.length}, newId=${newId}`);

    try {
      this._api.updateScene({
        elements: allElements,
        appState: {
          selectedElementIds: { [newId]: true },
          selectedGroupIds: {},
        },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      console.log("[DrawingService] ✅ updateScene 调用成功");
    } catch (e) {
      console.error("[DrawingService] ❌ updateScene 抛出异常:", e.stack || e);
      return { success: false, error: `updateScene 失败: ${e.message}` };
    }

    // ④ 保险：强制触发渲染刷新
    this._api.refresh();

    // ⑤ 更新光标位置
    this._lastPosition = {
      x: x + w + drawingConfig.elementSpacing,
      y: y,
    };
    if (this._lastPosition.x > 800) {
      this._lastPosition.x = 100;
      this._lastPosition.y += h + drawingConfig.elementSpacing;
    }

    this._elementCount++;
    this._recentElements.push({ id: newId, x, y, width: w, height: h });
    console.log(`[DrawingService] 🟢 shape 完成, id=${newId}, elementCount=${this._elementCount}, recent=${this._recentElements.length}`);
    return { success: true, elementId: newId };
  }

  // -----------------------------------------------------------------------
  // 线性元素（箭头/直线）
  // -----------------------------------------------------------------------

  _drawLinear(type, x, y, w, h, strokeColor) {
    const endX = x + (w || 150);
    const endY = y + (h || 0);

    console.log(`[DrawingService] ➡️ _drawLinear: type=${type} (${x},${y})→(${endX},${endY})`);

    const skeleton = {
      type: type === "arrow" ? "arrow" : "line",
      x, y,
      width: Math.abs(endX - x) || 150,
      height: Math.abs(endY - y),
      strokeColor,
      backgroundColor: drawingConfig.defaultBackgroundColor,
      fillStyle: drawingConfig.defaultFillStyle,
      strokeWidth: drawingConfig.defaultStrokeWidth,
      roughness: drawingConfig.defaultRoughness,
      opacity: drawingConfig.defaultOpacity,
      strokeStyle: "solid",
      angle: 0,
      points: [[0, 0], [endX - x, endY - y]],
    };

    const converted = convertToExcalidrawElements([skeleton]);
    if (!converted.length) {
      console.error("[DrawingService] ❌ 线性元素转换失败");
      return { success: false, error: "线性元素转换失败" };
    }

    const existing = this._api.getSceneElements();
    const allElements = [...existing, ...converted];
    const newId = converted[0].id;

    this._api.updateScene({
      elements: allElements,
      appState: { selectedElementIds: { [newId]: true }, selectedGroupIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    this._api.refresh();

    this._lastPosition = { x: endX + drawingConfig.elementSpacing, y: y };
    this._elementCount++;
    this._recentElements.push({ id: newId, x, y, width: Math.abs(endX - x) || 150, height: Math.abs(endY - y) || 0 });
    console.log(`[DrawingService] 🟢 linear 完成, id=${newId}`);
    return { success: true, elementId: newId };
  }

  // -----------------------------------------------------------------------
  // 自动连线（LLM 用）
  // -----------------------------------------------------------------------

  _drawLinearBetween(action, from, to, strokeColor) {
    // 从 from 元素右边缘中心 → to 元素左边缘中心
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;

    const skeleton = {
      type: action === "arrow" ? "arrow" : "line",
      x: x1, y: y1,
      width: Math.abs(x2 - x1) || 150,
      height: Math.abs(y2 - y1) || 0,
      strokeColor,
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      roughness: 1,
      opacity: 100,
      strokeStyle: "solid",
      angle: 0,
      points: [[0, 0], [x2 - x1, y2 - y1]],
    };

    const converted = convertToExcalidrawElements([skeleton]);
    if (!converted.length) return { success: false, error: "连线转换失败" };

    const existing = this._api.getSceneElements();
    const allElements = [...existing, ...converted];
    const newId = converted[0].id;

    this._api.updateScene({
      elements: allElements,
      appState: { selectedElementIds: { [newId]: true }, selectedGroupIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    this._api.refresh();

    this._elementCount++;
    console.log(`[DrawingService] 🟢 auto-connect 完成, ${from.id.slice(0,8)}→${to.id.slice(0,8)}`);
    return { success: true, elementId: newId };
  }

  // -----------------------------------------------------------------------
  // 文字
  // -----------------------------------------------------------------------

  _drawText(x, y, text, fontSize, strokeColor) {
    console.log(`[DrawingService] 🔤 _drawText: "${text}" at (${x},${y}) fontSize=${fontSize}`);

    const skeleton = {
      type: "text",
      x, y,
      width: text.length * fontSize * 0.6,
      height: fontSize * 1.5,
      text,
      fontSize,
      fontFamily: drawingConfig.defaultFontFamily,
      textAlign: "left",
      strokeColor,
      backgroundColor: drawingConfig.defaultBackgroundColor,
      fillStyle: "solid",
      strokeWidth: 1,
      roughness: 0,
      opacity: drawingConfig.defaultOpacity,
      strokeStyle: "solid",
      angle: 0,
    };

    const converted = convertToExcalidrawElements([skeleton]);
    if (!converted.length) {
      console.error("[DrawingService] ❌ 文字元素转换失败");
      return { success: false, error: "文字元素转换失败" };
    }

    const existing = this._api.getSceneElements();
    const allElements = [...existing, ...converted];
    const newId = converted[0].id;

    this._api.updateScene({
      elements: allElements,
      appState: { selectedElementIds: { [newId]: true }, selectedGroupIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    this._api.refresh();

    this._lastPosition = { x: x + 120 + drawingConfig.elementSpacing, y: y };
    this._elementCount++;
    this._recentElements.push({ id: newId, x, y, width: text.length * fontSize * 0.6, height: fontSize * 1.5 });
    console.log(`[DrawingService] 🟢 text 完成, id=${newId}`);
    return { success: true, elementId: newId };
  }

  // -----------------------------------------------------------------------
  // AI 文生图
  // -----------------------------------------------------------------------

  async _generateAndInsertImage(command) {
    const rawPrompt = command.text || "a beautiful illustration";
    const model = command.model || imgGenConfig.defaultModel;

    // ★ Prompt 增强（借鉴 SD-WebUI prompt engineering）
    const detectedStyle = PromptEnhancerService.detectStyle(rawPrompt);
    const enhanced = PromptEnhancerService.enhance(rawPrompt, detectedStyle);

    console.log(`[DrawingService] 🎨 文生图: model=${model} style=${enhanced.style}`);
    console.log(`[DrawingService] 📝 原始: "${rawPrompt}"`);
    console.log(`[DrawingService] 📝 增强: "${enhanced.enhanced}"`);

    const result = await ImageGenService.generate({
      prompt: enhanced.enhanced,
      model,
      size: imgGenConfig.defaultSize,
    });

    if (!result.success) {
      console.error("[DrawingService] ❌ 文生图失败:", result.error);
      return { success: false, error: result.error };
    }

    console.log("[DrawingService] ✅ 图片生成成功, dataURL 长度:", result.dataURL?.length || 0);

    const fileId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const mimeType = result.dataURL.match(/^data:(image\/\w+);/)?.[1] || "image/png";

    try {
      this._api.addFiles([{ id: fileId, dataURL: result.dataURL, mimeType, created: Date.now() }]);
      console.log("[DrawingService] 📁 addFiles 完成, fileId:", fileId);
    } catch (e) {
      console.error("[DrawingService] ❌ addFiles 失败:", e);
      return { success: false, error: `添加图片文件失败: ${e.message}` };
    }

    const displayW = result.displayWidth || imgGenConfig.displayWidth;
    const displayH = result.displayHeight || imgGenConfig.displayHeight;
    const cx = Math.max(100, this._lastPosition.x);
    const cy = Math.max(100, this._lastPosition.y);

    const imageSkeleton = {
      type: "image",
      x: cx, y: cy, width: displayW, height: displayH,
      fileId, status: "saved", scale: [1, 1],
      strokeColor: "transparent", backgroundColor: "transparent",
      fillStyle: "solid", strokeWidth: 0, roughness: 0, opacity: 100,
      angle: 0, strokeStyle: "solid", roundness: null,
      groupIds: [], frameId: null, boundElements: null,
      locked: false,
    };

    // ★ 使用 convertToExcalidrawElements 生成合法元素（自动分配 index）
    const converted = convertToExcalidrawElements([imageSkeleton]);
    if (!converted.length) return { success: false, error: "图片元素转换失败" };

    const existing = this._api.getSceneElements();
    this._api.updateScene({
      elements: [...existing, ...converted],
      appState: { selectedElementIds: { [converted[0].id]: true }, selectedGroupIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    this._api.refresh();

    this._lastPosition = { x: cx + displayW + drawingConfig.elementSpacing, y: cy };
    this._elementCount++;
    const newId = converted[0].id;
    this._recentElements.push({ id: newId, type: "image", x: cx, y: cy, width: displayW, height: displayH, fileId, color: "transparent", bgColor: "transparent" });

    console.log("[DrawingService] 🟢 文生图插入完成, id:", newId);
    return { success: true, elementId: newId };
  }
}

// ---------------------------------------------------------------------------
// 单例导出
// ---------------------------------------------------------------------------

const DrawingService = new DrawingServiceImpl();
export default DrawingService;
