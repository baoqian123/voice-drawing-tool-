/**
 * command-parser.js — 指令解析器（本地规则匹配）
 *
 * 职责：
 *   1. 将自然语言文本映射为结构化的 DrawCommand
 *   2. 支持单步指令、数量展开、复合指令拆分和空间布局
 *   3. 处理模糊表达的归一化（数字、方向、颜色、尺寸等）
 *
 * 设计原则：
 *   - 纯函数，无副作用，不依赖 DOM 或任何外部服务
 *   - 每个解析规则独立，方便添加/删除
 *   - 返回标准化的 DrawCommand 数组，供 DrawingService 消费
 *
 * @module command-parser
 */

import { drawing as drawingConfig } from "../config.js";

// ===========================================================================
// 常量 / 映射表
// ===========================================================================

/** 形状别名 → action type */
const SHAPE_ALIASES = {
  矩形: "rectangle", 长方形: "rectangle", 方形: "rectangle", 正方形: "rectangle",
  圆形: "ellipse", 圆: "ellipse", 椭圆: "ellipse", 圆圈: "ellipse",
  菱形: "diamond",
  箭头: "arrow", 连线: "arrow", 连接线: "arrow",
  线: "line", 直线: "line",
  文字: "text", 文本: "text", 写字: "text", 写: "text",
  删除: "delete", 移除: "delete", 去掉: "delete",
  撤销: "undo", 撤消: "undo", 回退: "undo",
  重做: "redo", 恢复: "redo",
  清空: "clear", 清除: "clear",
  全选: "selectAll",
  保存: "save", 导出: "save", 保存文件: "save", 下载: "save",
  导出PNG: "exportPNG", 导出图片: "exportPNG", 导出png: "exportPNG",
  导出JSON: "exportJSON", 导出json: "exportJSON", 导出文件: "exportJSON",
  加载: "load", 导入: "load", 打开文件: "load",
};

/** 中文数字 → 阿拉伯 */
const CN_NUM = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
/** 数量单位词（跟在数字后面） */
const QTY_UNITS = ["个", "只", "条", "根", "排", "列"];

/** 需检测的颜色名（长→短，防止"红"先于"红色"匹配） */
const COLORS = [
  "红色", "蓝色", "绿色", "黄色", "橙色", "紫色", "粉色",
  "黑色", "白色", "灰色", "透明",
  "红", "蓝", "绿", "黄", "橙", "紫", "粉", "黑", "白", "灰",
];

/** 填充/背景触发词 */
const FILL_TRIGGERS = ["填充", "背景", "底色", "填色", "内部"];

/** 复合指令连接词 */
const CONNECTORS = ["然后", "接着", "再画", "之后", "紧接着", "最后", "第一步", "第二步", "第三步", "首先"];

/** 布局方向词 */
const H_LAYOUT = ["排成一行", "横排", "横向", "水平排列", "并排", "一横排"];
const V_LAYOUT = ["排成一列", "竖排", "纵向", "垂直排列", "一竖排", "一列"];

// ===========================================================================
// 工具函数
// ===========================================================================

/**
 * 从文本中提取第一个数字（中文 + 阿拉伯）
 * 中文数字仅当后跟量词单位 (个/只/条) 或用于数量语境时才提取
 */
export function extractNumber(text) {
  const m = text.match(/(\d+)/);
  if (m) return parseInt(m[1], 10);
  for (const [cn, num] of Object.entries(CN_NUM)) {
    // 中文数字必须有量词单位或出现在数量语境中
    if (QTY_UNITS.some((u) => text.includes(cn + u))) return num;
    // "第一"/"第二" 等序数不算
  }
  return null;
}

/**
 * 从文本中提取所有数字
 */
export function extractNumbers(text) {
  const nums = [];
  for (const m of text.matchAll(/(\d+)/g)) nums.push(parseInt(m[1], 10));
  if (nums.length === 0) {
    for (const [cn, num] of Object.entries(CN_NUM)) {
      if (QTY_UNITS.some((u) => text.includes(cn + u))) nums.push(num);
    }
  }
  return nums;
}

/**
 * 从文本中提取颜色（返回{ stroke, fill }）
 */
function extractColor(text) {
  let stroke = null;
  let fill = null;
  // 按长度降序排序，防止"红"先匹配到"红色"
  const sorted = [...COLORS].sort((a, b) => b.length - a.length);
  for (const c of sorted) {
    if (!text.includes(c)) continue;
    // 判断是填充色还是描边色
    const isFill = FILL_TRIGGERS.some((t) => text.includes(t + c) || text.includes(c + t));
    if (isFill) fill = c;
    else if (!stroke) stroke = c; // 第一个匹配的颜色作为描边色
  }
  return { stroke, fill };
}

/**
 * 从文本中提取数量（用于展开）
 * "画三个矩形" → 3
 * "画3个矩形"  → 3
 */
function extractQuantity(text) {
  // 匹配 "N个" 或 "N 个" 模式
  const m = text.match(/(\d+)\s*个/);
  if (m) return parseInt(m[1], 10);
  // 匹配中文数字 + 个/只
  for (const [cn, num] of Object.entries(CN_NUM)) {
    if (new RegExp(`${cn}\\s*[个只]`).test(text)) return num;
  }
  return 1; // 默认 1 个
}

/**
 * 检测布局方向: 'horizontal' | 'vertical' | null
 */
function detectLayout(text) {
  if (H_LAYOUT.some((w) => text.includes(w))) return "horizontal";
  if (V_LAYOUT.some((w) => text.includes(w))) return "vertical";
  return null;
}

/**
 * 检测是否需要连线
 */
function shouldConnect(text) {
  return /用箭头连接|用线连接|连线|连起来|中间连|互相连接/.test(text);
}

/**
 * 是否为大尺寸
 */
function isLargeSize(text) {
  return /大[的个]?/.test(text) || /很大/.test(text);
}
function isSmallSize(text) {
  return /小[的个]?/.test(text) || /很小/.test(text);
}

// ===========================================================================
// 指令解析
// ===========================================================================

/**
 * 解析单条文本为 DrawCommand（不处理数量展开）
 */
function parseSingleCommand(text) {
  if (!text || !text.trim()) return null;
  const t = text.trim();

  // ---- 特殊操作 ----
  if (/撤销|撤消|回退/.test(t)) return { action: "undo" };
  if (/重做|恢复/.test(t)) return { action: "redo" };
  if (/清空|清除/.test(t)) return { action: "clear" };
  if (/全选/.test(t)) return { action: "selectAll" };
  if (/删除|移除|去掉/.test(t)) return { action: "delete" };

  // ---- AI 绘画指令检测（优先于形状匹配） ----
  const IMAGE_KEYWORDS = [
    "生成一张", "生成一幅", "生成", "画一张", "画一幅",
    "插画", "立绘", "角色图", "角色",
    "文生图", "AI绘画", "ai绘画", "绘画",
    "二次元", "动漫",
  ];
  for (const kw of IMAGE_KEYWORDS) {
    if (t.includes(kw)) {
      // 提取 prompt：包含关键词上下文的完整描述
      const idx = t.indexOf(kw) + kw.length;
      const afterKw = t.slice(idx).replace(/^[的个张幅]?\s*/u, "").trim();
      // 如果关键词后内容太短（<4字），取整句话去掉触发词前缀
      let prompt;
      if (afterKw.length >= 4) {
        prompt = afterKw;
      } else {
        // 合并：整句去掉 "生成一张" / "画一张" 等前缀
        prompt = t.replace(/^(生成|画|创建|制作|帮我画|帮我生成)\s*(一张|一幅|一个|一下)?\s*/u, "").trim();
        if (prompt.length < 4) prompt = t.trim(); // 兜底
      }
      prompt = prompt.replace(/[。，,\.！!？?、\s]+$/g, ""); // 去掉尾部标点
      // 检测模型指定: "用gemini生成..." / "用kling画..."
      let model = null;
      const modelMatch = prompt.match(/^(?:用|使用)\s*(gemini|kling|gemini-image|kling-image)\s*/);
      if (modelMatch) {
        model = modelMatch[1].includes("gemini") ? "gemini-image" : "kling-image";
        prompt = prompt.slice(modelMatch[0].length).trim();
      }
      console.log(`[command-parser] 🎨 AI绘画: keyword="${kw}" model=${model || "default"} prompt="${prompt.slice(0, 60)}..."`);
      return { action: "image", text: prompt || t, model, color: null, bgColor: null, x: null, y: null, width: null, height: null, fontSize: null };
    }
  }

  // ---- 识别形状 ----
  let shapeType = null;
  for (const [alias, type] of Object.entries(SHAPE_ALIASES)) {
    if (t.includes(alias)) { shapeType = type; break; }
  }
  if (!shapeType) return null;
  // 排除操作类（delete/undo 等已在上面匹配）
  if (["delete", "undo", "redo", "clear", "selectAll"].includes(shapeType)) {
    return { action: shapeType };
  }

  // ---- 提取修饰词 ----
  const colors = extractColor(t);
  const numbers = extractNumbers(t);

  const cmd = {
    action: shapeType,
    x: null, y: null,
    width: null, height: null,
    color: colors.stroke,
    bgColor: colors.fill,
    text: null,
    fontSize: null,
  };

  // 文字内容
  const textMatch =
    t.match(/["""](.+?)["""]/) ||
    t.match(/[''](.+?)['']/) ||
    t.match(/写[上入]?\s*["""]?(.+?)["""]?$/) ||
    t.match(/写\s*(.+)/);  // "写Hello" → "Hello"
  if (textMatch?.[1]) cmd.text = textMatch[1].trim();

  // 坐标 (x,y)
  const coord = t.match(/\((\d+)\s*[,，]\s*(\d+)\)/);
  if (coord) { cmd.x = parseInt(coord[1]); cmd.y = parseInt(coord[2]); }

  // 尺寸: 宽x高 或 "大/中/小"
  const whMatch = t.match(/宽\s*(\d+)\s*高\s*(\d+)/) || t.match(/(\d+)\s*[x×X]\s*(\d+)/);
  if (whMatch) { cmd.width = parseInt(whMatch[1]); cmd.height = parseInt(whMatch[2]); }
  else if (isLargeSize(t))  { cmd.width = 200; cmd.height = 140; }
  else if (isSmallSize(t)) { cmd.width = 60; cmd.height = 40; }
  else if (numbers.length >= 2 && numbers[0] > 10 && numbers[1] > 10) {
    cmd.width = numbers[0]; cmd.height = numbers[1];
  } else if (numbers.length === 1 && numbers[0] > 10) {
    cmd.width = numbers[0]; cmd.height = numbers[0];
  }

  // 字体大小
  if (/字号|字体大小/.test(t)) cmd.fontSize = numbers[0] || drawingConfig.defaultFontSize;

  return cmd;
}

// ===========================================================================
// 顶层 API（原始版，增强版在下方）
// ===========================================================================
// 注意：原始 parseCommand 已被增强版替换，见文件末尾

// ===========================================================================
// 内部辅助
// ===========================================================================

/** 按连接词拆分文本为独立指令片段 */
function splitByConnectors(text) {
  const pattern = CONNECTORS.join("|");
  return text
    .split(new RegExp(`(${pattern})`))
    .map((s) => s.trim())
    .filter((s) => s && !CONNECTORS.includes(s));
}

/** 将布局方向应用到命令序列 */
function applyLayout(commands, layout) {
  if (!layout || commands.length < 2) {
    // 单命令不布局，位置由 DrawingService 自动管理
    return;
  }

  const spacing = drawingConfig.elementSpacing;
  const baseX = 100, baseY = 100;

  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    if (cmd.action === "undo" || cmd.action === "redo" ||
        cmd.action === "clear" || cmd.action === "selectAll" ||
        cmd.action === "delete") continue;

    const w = cmd.width || 120;
    const h = cmd.height || 80;

    if (layout === "horizontal") {
      cmd.x = baseX + i * (w + spacing);
      cmd.y = baseY;
    } else {
      cmd.x = baseX;
      cmd.y = baseY + i * (h + spacing);
    }
  }
}

/** 在相邻元素之间插入箭头连线 */
function addConnections(commands) {
  const shapeCommands = commands.filter(
    (c) => !["undo", "redo", "clear", "selectAll", "delete", "arrow", "line"].includes(c.action)
  );

  const newArrows = [];
  for (let i = 0; i < shapeCommands.length - 1; i++) {
    const a = shapeCommands[i];
    const b = shapeCommands[i + 1];
    const ax = (a.x ?? 100) + (a.width ?? 120) / 2;
    const ay = (a.y ?? 100) + (a.height ?? 80) / 2;
    const bx = (b.x ?? 100) + (b.width ?? 120) / 2;
    const by = (b.y ?? 100) + (b.height ?? 80) / 2;

    newArrows.push({
      action: "arrow",
      x: ax, y: ay,
      width: bx - ax,
      height: by - ay,
      color: a.color,
      bgColor: null,
      text: null,
      fontSize: null,
    });
  }

  // 将箭头插在形状序列之后
  commands.push(...newArrows);
}

// ===========================================================================
// 编辑指令（P1: 元素修改 / 选中 / 对齐 / 层级 / 复制 / 视图）
// ===========================================================================

/** 修改类触发词 */
const MODIFY_TRIGGERS = ["改成", "改为", "变成", "换成", "换成颜色", "修改为"];
const SIZE_UP = ["放大", "变大", "大一点", "更大", "增大"];
const SIZE_DOWN = ["缩小", "变小", "小一点", "更小", "减小"];
const MOVE_TRIGGERS = ["移到", "移动到", "挪到", "搬到"];
const POSITIONS = {
  左上: { x: 0, y: 0 }, 右上: { x: 600, y: 0 },
  左下: { x: 0, y: 400 }, 右下: { x: 600, y: 400 },
  左边: { x: 0 }, 右边: { x: 600 }, 上边: { y: 0 }, 下边: { y: 400 },
  中间: { x: 300, y: 200 }, 中央: { x: 300, y: 200 }, 中心: { x: 300, y: 200 },
};

/** 对齐触发词 */
const ALIGN_TRIGGERS = {
  左对齐: "left", 右对齐: "right", 顶部对齐: "top", 底部对齐: "bottom",
  水平居中: "center-h", 垂直居中: "center-v", 居中对齐: "center-h",
};
const DISTRIBUTE_TRIGGERS = {
  水平分布: "horizontal", 横向分布: "horizontal", 等距分布: "horizontal",
  垂直分布: "vertical", 纵向分布: "vertical",
};

/** 层级触发词 */
const LAYER_TRIGGERS = {
  置顶: "front", 置于顶层: "front", 移到最上面: "front",
  置底: "back", 置于底层: "back", 移到最下面: "back",
  上移一层: "forward", 下移一层: "backward",
};

/** 视图触发词 */
const VIEW_TRIGGERS = {
  放大画布: { zoom: 1.3 }, 缩小画布: { zoom: 0.7 },
  放大: { zoom: 1.3 }, 缩小: { zoom: 0.7 },
  重置视图: { reset: true }, 还原视图: { reset: true },
};

/**
 * 解析编辑类指令（元素修改/选中/对齐/层级/复制/视图）
 */
function parseEditCommand(text) {
  if (!text?.trim()) return null;

  // ---- 对齐 ----
  for (const [kw, align] of Object.entries(ALIGN_TRIGGERS)) {
    if (text.includes(kw)) return { action: "align", align };
  }

  // ---- 分布 ----
  for (const [kw, dir] of Object.entries(DISTRIBUTE_TRIGGERS)) {
    if (text.includes(kw)) return { action: "distribute", direction: dir };
  }

  // ---- 层级 ----
  for (const [kw, layer] of Object.entries(LAYER_TRIGGERS)) {
    if (text.includes(kw)) return { action: "reorder", layer };
  }

  // ---- 复制 ----
  if (/复制|拷贝|再?画?一个(一模)?一样的/.test(text)) {
    return { action: "duplicate" };
  }

  // ---- 分组 ----
  if (/组成一组|组合|编组|成组/.test(text)) {
    return { action: "group" };
  }
  if (/取消(组合|分组|编组)|解散/.test(text)) {
    return { action: "ungroup" };
  }

  // ---- 视图 ----
  for (const [kw, v] of Object.entries(VIEW_TRIGGERS)) {
    if (text.includes(kw)) {
      const cmd = { action: "view", ...v };
      return cmd;
    }
  }
  // 缩放到具体值
  const zoomMatch = text.match(/缩放[到至]?\s*(\d+)%?/);
  if (zoomMatch) {
    return { action: "view", zoom: parseInt(zoomMatch[1]) / 100 };
  }

  // ---- 颜色修改 ("改成红色" / "改成蓝色背景") ----
  for (const trig of MODIFY_TRIGGERS) {
    if (!text.includes(trig)) continue;
    const afterModify = text.slice(text.indexOf(trig) + trig.length).trim();
    const colors = extractColor(afterModify);
    if (colors.stroke || colors.fill) {
      return {
        action: "modify",
        color: colors.stroke,
        bgColor: colors.fill,
        opacity: null,
        strokeWidth: null,
      };
    }
  }

  // ---- 透明度 ----
  const opacityMatch = text.match(/透明度\s*(\d+)%?/);
  if (opacityMatch) {
    return {
      action: "modify",
      color: null, bgColor: null,
      opacity: parseInt(opacityMatch[1]),
      strokeWidth: null,
    };
  }

  // ---- 边框粗细 ----
  const strokeMatch = text.match(/边框\s*(\d+)\s*px|边框加粗|加粗边框|边框\s*(\d+)/);
  if (strokeMatch) {
    let width = strokeMatch[1] ? parseInt(strokeMatch[1]) : strokeMatch[2] ? parseInt(strokeMatch[2]) : 4;
    return { action: "modify", color: null, bgColor: null, opacity: null, strokeWidth: width };
  }
  if (/边框加粗/.test(text)) {
    return { action: "modify", color: null, bgColor: null, opacity: null, strokeWidth: 4 };
  }

  // ---- 尺寸变化（"放大"/"缩小"无指代 → 对选中元素操作）----
  if (SIZE_UP.some(w => text.includes(w)) || SIZE_DOWN.some(w => text.includes(w))) {
    const isUp = SIZE_UP.some(w => text.includes(w));
    return { action: "resize", scale: isUp ? 1.5 : 0.67 };
  }

  // ---- 移动（"移到右边"/"移到左上角"）----
  for (const trig of MOVE_TRIGGERS) {
    if (!text.includes(trig)) continue;
    for (const [pos, coords] of Object.entries(POSITIONS)) {
      if (text.includes(pos)) {
        return { action: "move", ...coords };
      }
    }
  }

  // ---- 选中（"选中那个圆" / "选第一个矩形"）----
  if (/选中|选择/.test(text)) {
    const colors = extractColor(text);
    const ref = { color: colors.stroke, type: null, index: null, position: null };
    // 检测类型
    for (const [cn, type] of Object.entries({
      矩形: "rectangle", 长方形: "rectangle", 圆: "ellipse", 圆形: "ellipse",
      椭圆: "ellipse", 菱形: "diamond", 文字: "text", 箭头: "arrow",
    })) {
      if (text.includes(cn)) { ref.type = type; break; }
    }
    // 检测序号
    const ordinalMatch = text.match(/第([一二两三四五六七八九十\d]+)个/);
    if (ordinalMatch) {
      const map = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
      ref.index = parseInt(ordinalMatch[1]) || map[ordinalMatch[1]] || 1;
    }
    // 检测位置
    for (const pos of Object.keys(POSITIONS)) {
      if (text.includes(pos)) { ref.position = pos; break; }
    }
    return { action: "select", ref };
  }

  return null;
}

// ===========================================================================
// 批量操作指令
// ===========================================================================

function parseBatchCommand(text) {
  if (!text?.trim()) return null;

  // "把所有圆形改成红色" / "把所有矩形填充黄色"
  const batchMatch = text.match(/把所[有有的]?\s*(.+?)\s*(改成|改为|变成|换成)\s*(.+)/);
  if (!batchMatch) {
    // "所有圆形变成蓝色"
    const altMatch = text.match(/所[有有的]?\s*(.+?)\s*(改成|改为|变成|换成|填充)\s*(.+)/);
    if (!altMatch) return null;
  }

  const match = batchMatch || text.match(/所[有有的]?\s*(.+?)\s*(改成|改为|变成|换成|填充)\s*(.+)/);
  if (!match) return null;

  const typeStr = match[1].trim();
  const valueStr = match[3].trim();

  // 类型映射
  let filterType = null;
  for (const [cn, en] of Object.entries({
    矩形: "rectangle", 长方形: "rectangle", 圆形: "ellipse", 圆: "ellipse",
    椭圆: "ellipse", 菱形: "diamond", 文字: "text", 箭头: "arrow", 线: "line",
  })) {
    if (typeStr.includes(cn)) { filterType = en; break; }
  }

  // 值解析
  let props = { color: null, bgColor: null, opacity: null, strokeWidth: null };
  const colors = extractColor(valueStr);
  if (colors.stroke) props.color = colors.stroke;
  if (colors.fill) props.bgColor = colors.fill;

  const opacityMatch = valueStr.match(/透明度\s*(\d+)%?/);
  if (opacityMatch) props.opacity = parseInt(opacityMatch[1]);

  if (/加粗/.test(valueStr)) props.strokeWidth = 4;
  const swMatch = valueStr.match(/边框\s*(\d+)/);
  if (swMatch) props.strokeWidth = parseInt(swMatch[1]);

  return {
    action: "batchModify",
    props,
    filter: { type: filterType },
  };
}

// ===========================================================================
// 帮助/引导指令
// ===========================================================================

const HELP_TEXT = `你可以使用以下语音指令：
一、基础绘图：画矩形、画圆形、画菱形、画箭头、画直线、写文字
二、颜色和尺寸：红色、蓝色、大的、宽200高100
三、复合指令：画三个蓝色矩形排成一行、画矩形和圆用箭头连接
四、修改编辑：改成红色、放大、缩小、移到右边、复制、删除
五、对齐分布：左对齐、右对齐、水平居中、等距分布
六、层级操作：置顶、置底、上移一层、下移一层
七、分组操作：组成一组、取消分组
八、批量操作：把所有圆形改成蓝色
九、视图控制：放大画布、缩小画布、重置视图
十、文件操作：保存、导出PNG、导入文件`;

function parseHelpCommand(text) {
  if (!text?.trim()) return null;

  if (/你能做什么|帮助|怎么用|支持哪些|有什么功能|指令列表|可以做什么|使用帮助|说明/.test(text)) {
    return {
      action: "help",
      text: HELP_TEXT,
    };
  }
  return null;
}

// ===========================================================================
// 人类可读描述
// ===========================================================================

export function describeCommand(command) {
  if (!command) return "未知指令";

  const labels = {
    rectangle: "矩形", ellipse: "圆形", diamond: "菱形",
    arrow: "箭头", line: "直线", text: "文字",
    undo: "撤销", redo: "重做", clear: "清空画布",
    delete: "删除选中元素", selectAll: "全选",
    align: "对齐", distribute: "分布", reorder: "层级调整",
    duplicate: "复制", group: "分组", ungroup: "取消分组",
    modify: "修改元素", resize: "调整大小", move: "移动元素",
    select: "选中元素", view: "视图操作", help: "帮助",
    batchModify: "批量修改", save: "保存", load: "加载",
    exportPNG: "导出PNG", exportJSON: "导出JSON",
  };

  let desc = labels[command.action] || command.action;
  if (command.color) desc += ` (${command.color})`;
  if (command.text) desc += ` "${command.text}"`;
  if (command.width) desc += ` ${command.width}×${command.height || command.width}`;
  return desc;
}

// ===========================================================================
// 顶层 API（增强版）
// ===========================================================================

/**
 * 解析自然语言 → DrawCommand[]
 * 增强版：额外返回 editCommands / viewCommands / help
 */
export function parseCommand(text) {
  if (!text || !text.trim()) {
    return { commands: [], raw: text || "", parsed: false, message: "指令文本为空，请说出绘图指令" };
  }

  const t = text.trim();

  // ---- 0. 帮助指令（最高优先级）----
  const helpCmd = parseHelpCommand(t);
  if (helpCmd) {
    return {
      commands: [helpCmd],
      raw: t,
      parsed: true,
      message: "📖 指令帮助",
    };
  }

  // ---- 0.5 编辑类指令 ----  (P1: 对齐/层级/复制/分组/视图/选中/修改)
  const editCmd = parseEditCommand(t);
  if (editCmd) {
    return {
      commands: [editCmd],
      raw: t,
      parsed: true,
      message: `✅ 识别为: ${describeCommand(editCmd)}`,
    };
  }

  // ---- 0.6 批量操作指令 ----
  const batchCmd = parseBatchCommand(t);
  if (batchCmd) {
    return {
      commands: [batchCmd],
      raw: t,
      parsed: true,
      message: `✅ 批量操作: ${describeCommand(batchCmd)}`,
    };
  }

  // ---- 1. 检测复合指令：按连接词拆分 ----
  let parts = [t];
  const hasConnector = CONNECTORS.some((c) => t.includes(c));
  if (hasConnector) {
    parts = splitByConnectors(t);
  }

  const layout = detectLayout(t);
  const needConnect = shouldConnect(t);

  // ---- 2. 逐段解析 ----
  let allCommands = [];
  for (const part of parts) {
    const qty = extractQuantity(part);
    const single = parseSingleCommand(part);

    if (!single) continue;

    if (qty > 1) {
      for (let i = 0; i < qty; i++) {
        allCommands.push({ ...single, x: null, y: null });
      }
    } else {
      allCommands.push(single);
    }
  }

  if (allCommands.length === 0) {
    return {
      commands: [],
      raw: t,
      parsed: false,
      message: `无法解析指令: "${t}"。\n支持: 画矩形/圆形/箭头/线/文字 + 颜色 + 大小\n复合指令可用 "然后"/"接着" 连接\n编辑:"改成蓝色"/"对齐"/"置顶"/"复制"`,
    };
  }

  // ---- 3. 自动布局 ----
  applyLayout(allCommands, layout);

  // ---- 4. 自动连线 ----
  if (needConnect) {
    addConnections(allCommands);
  }

  return {
    commands: allCommands,
    raw: t,
    parsed: true,
    message: allCommands.length > 1
      ? `✅ 解析出 ${allCommands.length} 个步骤${layout ? ` (${layout === "horizontal" ? "水平" : "垂直"}排列)` : ""}`
      : `✅ 识别为: ${describeCommand(allCommands[0])}`,
  };
}

export default { parseCommand, extractNumber, extractNumbers, describeCommand };
