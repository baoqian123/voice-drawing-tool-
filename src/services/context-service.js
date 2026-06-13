/**
 * context-service.js — 会话上下文服务
 *
 * 职责：
 *   1. 跟踪当前选中元素、最近创建/修改的元素
 *   2. 维护会话上下文：上一条指令、上一步操作、画布状态
 *   3. 解析指代表达式："那个"、"它"、"第一个"、"左边的"
 *   4. 支持连续对话式修改（"把它改成蓝色"）
 *
 * @module context-service
 */

class ContextServiceImpl {
  constructor() {
    /** @type {{ id: string, type: string, x: number, y: number, color: string|null }[]} */
    this._recentElements = [];

    /** @type {string|null} 当前选中的元素 ID */
    this._selectedId = null;

    /** @type {string[]} 多选元素 ID 列表 */
    this._selectedIds = [];

    /** 上一条成功执行的指令 */
    this._lastCommand = null;

    /** 上一段识别文本 */
    this._lastText = "";

    /** 对话轮次 */
    this._turnCount = 0;

    /** 最后提到的元素类型（用于指代消解） */
    this._lastMentionedType = null;

    /** 最后提到的颜色 */
    this._lastMentionedColor = null;

    /** 画布元素总数 */
    this._elementCount = 0;

    /** @type {Function[]} */
    this._subscribers = [];
  }

  // ---- 订阅 ----

  subscribe(cb) {
    this._subscribers.push(cb);
    return () => { this._subscribers = this._subscribers.filter(c => c !== cb); };
  }

  _notify() {
    const snap = this.getState();
    this._subscribers.forEach(cb => { try { cb(snap); } catch {} });
  }

  getState() {
    return {
      selectedId: this._selectedId,
      selectedIds: [...this._selectedIds],
      recentElements: [...this._recentElements],
      lastCommand: this._lastCommand,
      lastText: this._lastText,
      turnCount: this._turnCount,
      lastMentionedType: this._lastMentionedType,
      lastMentionedColor: this._lastMentionedColor,
      elementCount: this._elementCount,
    };
  }

  // ---- 元素追踪 ----

  /** 记录新创建的元素 */
  addElements(elements) {
    for (const el of elements) {
      this._recentElements.push({
        id: el.id,
        type: el.type,
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        color: el.strokeColor,
        bgColor: el.backgroundColor,
        text: el.text || null,
      });
      this._elementCount++;
    }
    // 最多保留 50 个
    if (this._recentElements.length > 50) {
      this._recentElements = this._recentElements.slice(-50);
    }
  }

  /** 更新画布元素列表 */
  syncElements(allElements) {
    this._elementCount = allElements.length;
    // 把已经不存在的元素从 recentElements 中移除
    const ids = new Set(allElements.map(e => e.id));
    this._recentElements = this._recentElements.filter(e => ids.has(e.id));
    // 更新坐标/颜色等信息
    for (const recent of this._recentElements) {
      const live = allElements.find(e => e.id === recent.id);
      if (live) {
        recent.x = live.x; recent.y = live.y;
        recent.width = live.width; recent.height = live.height;
        recent.color = live.strokeColor;
        recent.bgColor = live.backgroundColor;
        recent.text = live.text || null;
      }
    }
  }

  // ---- 选中管理 ----

  setSelected(id) {
    this._selectedId = id;
    this._selectedIds = id ? [id] : [];
    this._notify();
  }

  setSelectedIds(ids) {
    this._selectedIds = ids;
    this._selectedId = ids.length > 0 ? ids[0] : null;
    this._notify();
  }

  getSelected() {
    return this._selectedId;
  }

  getSelectedAll() {
    return [...this._selectedIds];
  }

  // ---- 指令追踪 ----

  recordCommand(text, commands, result) {
    this._lastText = text;
    this._lastCommand = {
      text,
      commands: commands.map(c => ({ ...c })),
      result,
      timestamp: Date.now(),
    };
    this._turnCount++;

    // 提取提及的类型和颜色
    for (const cmd of commands) {
      if (cmd.action && !["undo", "redo", "clear", "selectAll", "delete", "arrow", "line"].includes(cmd.action)) {
        this._lastMentionedType = cmd.action;
      }
      if (cmd.color) this._lastMentionedColor = cmd.color;
    }

    this._notify();
  }

  // ---- 指代消解 ----

  /**
   * 解析"那个红色的矩形"、"第一个圆"等指代表达式
   * @param {{ type?: string, color?: string, index?: number, position?: string }} ref
   * @param {object[]} allElements - 当前画布所有元素
   * @returns {object|null} 匹配的元素
   */
  resolveReference(ref, allElements) {
    if (!allElements?.length) return null;

    let candidates = [...allElements]
      .filter(e => e.type !== "arrow" && e.type !== "line" && !e.isDeleted);

    // 按类型过滤
    if (ref.type) {
      const typeMap = { 矩形: "rectangle", 长方形: "rectangle", 圆: "ellipse", 圆形: "ellipse", 椭圆: "ellipse", 菱形: "diamond", 文字: "text", 文本: "text" };
      const targetType = typeMap[ref.type] || ref.type;
      candidates = candidates.filter(e => e.type === targetType);
    }

    // 按颜色过滤
    if (ref.color) {
      const colorMap = { 红: "#e03131", 红色: "#e03131", 蓝: "#1971c2", 蓝色: "#1971c2", 绿: "#2f9e44", 绿色: "#2f9e44", 黄: "#f08c00", 黄色: "#f08c00", 橙: "#e8590c", 橙色: "#e8590c", 紫: "#7048e8", 紫色: "#7048e8", 粉: "#d6336c", 粉色: "#d6336c", 黑: "#1e1e1e", 黑色: "#1e1e1e", 白: "#ffffff", 白色: "#ffffff", 灰: "#868e96", 灰色: "#868e96" };
      const targetColor = colorMap[ref.color] || ref.color;
      candidates = candidates.filter(e => e.strokeColor === targetColor);
    }

    // 按位置
    if (ref.position) {
      candidates = this._filterByPosition(candidates, ref.position);
    }

    // 按索引
    if (ref.index !== undefined && ref.index < candidates.length) {
      return candidates[ref.index];
    }

    // 返回第一个或最近创建的
    if (candidates.length > 0) {
      // 优先返回最近创建的
      for (let i = this._recentElements.length - 1; i >= 0; i--) {
        const match = candidates.find(c => c.id === this._recentElements[i].id);
        if (match) return match;
      }
      return candidates[candidates.length - 1]; // 最后一个（最新）
    }

    return null;
  }

  /**
   * 解析文中的指代表达
   * "把它改成蓝色" → { type: 'modify', target: lastCreatedElement, property: 'color', value: '蓝色' }
   * "那个红色矩形变大一点" → { type: 'modify', target: resolvedElement, ... }
   */
  parseReferentialCommand(text, allElements) {
    if (!text) return null;

    // ① 指代词检测
    const hasReference = /把它|把这个|那个|这个|它/.test(text);

    if (hasReference) {
      // 优先用当前选中的元素
      const selected = allElements?.find(e => e.id === this._selectedId);
      const target = selected || (this._recentElements.length > 0
        ? allElements?.find(e => e.id === this._recentElements[this._recentElements.length - 1].id)
        : null);

      if (!target) return null;

      return { type: "modify", target, raw: text };
    }

    // ② "第N个" / "第一个"
    const ordinalMatch = text.match(/第([一二两三四五六七八九十\d]+)个/);
    if (ordinalMatch) {
      const numMap = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
      let index = parseInt(ordinalMatch[1]);
      if (isNaN(index)) index = numMap[ordinalMatch[1]] || 1;

      const shapes = allElements?.filter(e => e.type !== "arrow" && e.type !== "line" && !e.isDeleted) || [];
      const target = shapes[index - 1];
      if (target) return { type: "select", target, index, raw: text };
    }

    return null;
  }

  // ---- 位置过滤 ----

  _filterByPosition(elements, position) {
    if (!elements.length) return [];

    // 按 x 坐标排序
    const byX = [...elements].sort((a, b) => a.x - b.x);
    // 按 y 坐标排序
    const byY = [...elements].sort((a, b) => a.y - b.y);

    switch (position) {
      case "左边": case "最左": return [byX[0]];
      case "右边": case "最右": return [byX[byX.length - 1]];
      case "上边": case "最上": return [byY[0]];
      case "下边": case "最下": return [byY[byY.length - 1]];
      case "中间": case "中央":
        const midX = byX[Math.floor(byX.length / 2)];
        return [midX];
      default: return elements;
    }
  }

  // ---- 重置 ----

  reset() {
    this._recentElements = [];
    this._selectedId = null;
    this._selectedIds = [];
    this._lastCommand = null;
    this._lastText = "";
    this._turnCount = 0;
    this._lastMentionedType = null;
    this._lastMentionedColor = null;
    this._elementCount = 0;
    this._notify();
  }
}

const ContextService = new ContextServiceImpl();
export default ContextService;
