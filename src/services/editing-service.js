/**
 * editing-service.js — 元素编辑服务
 *
 * 职责：
 *   1. 对齐 / 分布 / 层级调整 / 分组 / 复制粘贴
 *   2. 封装 Excalidraw 元素编辑 API
 *   3. 返回操作结果，供 TTS 播报
 *
 * @module editing-service
 */

import { drawing as drawingConfig } from "../config.js";

const TYPE_MAP = {
  矩形: "rectangle", 长方形: "rectangle", 方形: "rectangle",
  圆: "ellipse", 圆形: "ellipse", 椭圆: "ellipse",
  菱形: "diamond",
  箭头: "arrow", 线: "line", 直线: "line",
  文字: "text", 文本: "text",
};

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

class EditingServiceImpl {
  constructor() {
    this._api = null;
  }

  bind(api) { this._api = api; }

  isReady() { return this._api !== null && !this._api.isDestroyed; }

  // ==================== 对齐 ====================

  /**
   * 对齐选中/所有元素
   * @param {'left'|'right'|'top'|'bottom'|'center-h'|'center-v'} align
   * @param {string[]} [elementIds] - 为空则操作全部
   */
  align(align, elementIds = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const elements = this._getTargetElements(elementIds);
    if (elements.length < 2) {
      return { success: false, error: "需要至少 2 个元素才能对齐" };
    }

    const shapes = elements.filter(e => !["arrow", "line"].includes(e.type));
    if (shapes.length < 2) {
      return { success: false, error: "需要至少 2 个形状元素才能对齐" };
    }

    let referenceValue;
    switch (align) {
      case "left":   referenceValue = Math.min(...shapes.map(e => e.x)); break;
      case "right":  referenceValue = Math.max(...shapes.map(e => e.x + e.width)); break;
      case "top":    referenceValue = Math.min(...shapes.map(e => e.y)); break;
      case "bottom": referenceValue = Math.max(...shapes.map(e => e.y + e.height)); break;
      case "center-h": referenceValue = shapes.reduce((s, e) => s + e.x + e.width / 2, 0) / shapes.length; break;
      case "center-v": referenceValue = shapes.reduce((s, e) => s + e.y + e.height / 2, 0) / shapes.length; break;
      default: return { success: false, error: `不支持的对齐方式: ${align}` };
    }

    const updated = [];
    for (const el of elements) {
      const clone = { ...el };
      switch (align) {
        case "left":   clone.x = referenceValue; break;
        case "right":  clone.x = referenceValue - clone.width; break;
        case "top":    clone.y = referenceValue; break;
        case "bottom": clone.y = referenceValue - clone.height; break;
        case "center-h": clone.x = referenceValue - clone.width / 2; break;
        case "center-v": clone.y = referenceValue - clone.height / 2; break;
      }
      updated.push(clone);
    }

    this._applyUpdate(updated);
    const labels = { left: "左对齐", right: "右对齐", top: "顶部对齐", bottom: "底部对齐", "center-h": "水平居中", "center-v": "垂直居中" };
    return { success: true, message: `✅ 已${labels[align]} ${elements.length} 个元素` };
  }

  // ==================== 分布 ====================

  distribute(direction, elementIds = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const elements = this._getTargetElements(elementIds);
    const shapes = elements.filter(e => !["arrow", "line"].includes(e.type));
    if (shapes.length < 3) {
      return { success: false, error: "需要至少 3 个元素才能等距分布" };
    }

    const sorted = direction === "horizontal"
      ? shapes.sort((a, b) => a.x - b.x)
      : shapes.sort((a, b) => a.y - b.y);

    const totalSpan = direction === "horizontal"
      ? sorted[sorted.length - 1].x + sorted[sorted.length - 1].width - sorted[0].x
      : sorted[sorted.length - 1].y + sorted[sorted.length - 1].height - sorted[0].y;

    const totalSize = sorted.reduce((s, e) => s + (direction === "horizontal" ? e.width : e.height), 0);
    const gap = (totalSpan - totalSize) / (sorted.length - 1);

    const updated = [];
    let cursor = direction === "horizontal" ? sorted[0].x : sorted[0].y;
    for (const el of sorted) {
      const clone = { ...el };
      if (direction === "horizontal") {
        clone.x = cursor;
        cursor += clone.width + gap;
      } else {
        clone.y = cursor;
        cursor += clone.height + gap;
      }
      updated.push(clone);
    }

    this._applyUpdate(updated);
    return { success: true, message: `✅ 已${direction === "horizontal" ? "水平" : "垂直"}等距分布 ${elements.length} 个元素` };
  }

  // ==================== 层级 ====================

  /**
   * @param {'front'|'back'|'forward'|'backward'} action
   */
  reorder(action, elementIds = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const all = this._api.getSceneElements();
    const targetIds = new Set(elementIds || this._api.getAppState().selectedElementIds || {});
    if (targetIds.size === 0) return { success: false, error: "未选中任何元素" };

    let elements = [...all];
    const targets = elements.filter(e => targetIds.has(e.id));
    const others = elements.filter(e => !targetIds.has(e.id));

    switch (action) {
      case "front":
        elements = [...others, ...targets];
        break;
      case "back":
        elements = [...targets, ...others];
        break;
      case "forward":
        for (const t of targets) {
          const idx = elements.indexOf(t);
          if (idx < elements.length - 1) {
            [elements[idx], elements[idx + 1]] = [elements[idx + 1], elements[idx]];
          }
        }
        break;
      case "backward":
        for (const t of [...targets].reverse()) {
          const idx = elements.indexOf(t);
          if (idx > 0) {
            [elements[idx], elements[idx - 1]] = [elements[idx - 1], elements[idx]];
          }
        }
        break;
    }

    this._api.updateScene({ elements });
    this._api.refresh();

    const labels = { front: "置顶", back: "置底", forward: "上移一层", backward: "下移一层" };
    return { success: true, message: `✅ 已${labels[action]} ${targets.length} 个元素` };
  }

  // ==================== 复制粘贴 ====================

  duplicate(elementIds = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const all = this._api.getSceneElements();
    const targetIds = new Set(elementIds) || this._api.getAppState().selectedElementIds || {};
    const targets = all.filter(e => targetIds.has(e.id));

    if (targets.length === 0) {
      // 复制所有非线元素
      const shapes = all.filter(e => e.type !== "arrow" && e.type !== "line");
      if (shapes.length === 0) return { success: false, error: "画布上没有可复制的元素" };
      targets.push(shapes[shapes.length - 1]);
    }

    const clones = targets.map(e => ({
      ...e,
      id: `dup-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      x: e.x + 30,
      y: e.y + 30,
      seed: Math.floor(Math.random() * 1000000),
      version: 1,
      versionNonce: 0,
      updated: Date.now(),
    }));

    const allElements = [...all, ...clones];
    this._api.updateScene({
      elements: allElements,
      appState: {
        selectedElementIds: Object.fromEntries(clones.map(c => [c.id, true])),
        selectedGroupIds: {},
      },
    });
    this._api.refresh();
    return { success: true, message: `✅ 已复制 ${targets.length} 个元素`, elementIds: clones.map(c => c.id) };
  }

  // ==================== 分组 ====================

  group(elementIds = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const elements = this._getTargetElements(elementIds);
    if (elements.length < 2) return { success: false, error: "需要至少 2 个元素才能分组" };

    const groupId = `g-${Date.now()}`;
    const updated = elements.map(e => ({
      ...e,
      groupIds: [...(e.groupIds || []), groupId],
    }));

    const all = this._api.getSceneElements();
    for (const u of updated) {
      const idx = all.findIndex(e => e.id === u.id);
      if (idx >= 0) all[idx] = u;
    }

    this._api.updateScene({ elements: all });
    this._api.refresh();
    return { success: true, message: `✅ 已将 ${elements.length} 个元素组成一组`, groupId };
  }

  ungroup(groupId = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const all = this._api.getSceneElements();
    let count = 0;
    const updated = all.map(e => {
      if (groupId ? e.groupIds?.includes(groupId) : e.groupIds?.length > 0) {
        count++;
        return { ...e, groupIds: groupId ? e.groupIds.filter(g => g !== groupId) : [] };
      }
      return e;
    });

    if (count === 0) return { success: false, error: "没有找到分组元素" };

    this._api.updateScene({ elements: updated });
    this._api.refresh();
    return { success: true, message: `✅ 已取消分组 (${count} 个元素)` };
  }

  // ==================== 样式批量修改 ====================

  /**
   * 批量修改元素属性
   * @param {{ color?: string, bgColor?: string, opacity?: number, strokeWidth?: number, fontSize?: number }} props
   * @param {{ type?: string, color?: string }} [filter] - 过滤条件
   */
  batchModify(props, filter = null) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };

    const all = this._api.getSceneElements();
    let targets = all.filter(e => !e.isDeleted);

    // 按类型过滤
    if (filter?.type) {
      const targetType = TYPE_MAP[filter.type] || filter.type;
      targets = targets.filter(e => e.type === targetType);
    }

    // 按颜色过滤
    if (filter?.color) {
      const targetColor = COLOR_MAP[filter.color] || filter.color;
      targets = targets.filter(e => e.strokeColor === targetColor);
    }

    if (targets.length === 0) return { success: false, error: "没有匹配的元素" };

    const updated = targets.map(e => {
      const clone = { ...e };
      if (props.color)     clone.strokeColor = COLOR_MAP[props.color] || props.color;
      if (props.bgColor)   clone.backgroundColor = COLOR_MAP[props.bgColor] || props.bgColor;
      if (props.opacity)   clone.opacity = Math.min(100, Math.max(0, props.opacity));
      if (props.strokeWidth) clone.strokeWidth = Math.max(1, props.strokeWidth);
      if (props.fontSize && e.type === "text") clone.fontSize = props.fontSize;
      return clone;
    });

    const allElements = [...all];
    for (const u of updated) {
      const idx = allElements.findIndex(e => e.id === u.id);
      if (idx >= 0) allElements[idx] = u;
    }

    this._api.updateScene({ elements: allElements });
    this._api.refresh();

    const desc = [];
    if (props.color) desc.push(`描边→${props.color}`);
    if (props.bgColor) desc.push(`填充→${props.bgColor}`);
    if (props.opacity) desc.push(`透明度→${props.opacity}%`);
    if (props.strokeWidth) desc.push(`边框→${props.strokeWidth}px`);

    return { success: true, message: `✅ 已修改 ${targets.length} 个元素: ${desc.join(", ")}` };
  }

  // ==================== 视图操作 ====================

  zoom(factor) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };
    const state = this._api.getAppState();
    const newZoom = (state.zoom?.value || 1) * factor;
    this._api.updateScene({ appState: { zoom: { value: Math.min(5, Math.max(0.1, newZoom)) } } });
    this._api.refresh();
    return { success: true, message: `✅ 缩放至 ${Math.round(newZoom * 100)}%` };
  }

  scrollTo(x, y) {
    if (!this.isReady()) return { success: false, error: "画布未就绪" };
    this._api.updateScene({ appState: { scrollX: x, scrollY: y } });
    this._api.refresh();
    return { success: true, message: `✅ 已滚动到 (${Math.round(x)}, ${Math.round(y)})` };
  }

  // ==================== 内部 ====================

  _getTargetElements(elementIds) {
    const all = this._api.getSceneElements();
    if (elementIds && elementIds.length > 0) {
      return all.filter(e => elementIds.includes(e.id));
    }
    // 默认使用选中的元素
    const selectedIds = Object.keys(this._api.getAppState().selectedElementIds || {});
    if (selectedIds.length > 0) {
      return all.filter(e => selectedIds.includes(e.id));
    }
    return all.filter(e => !e.isDeleted);
  }

  _applyUpdate(updatedElements) {
    const all = this._api.getSceneElements();
    for (const u of updatedElements) {
      const idx = all.findIndex(e => e.id === u.id);
      if (idx >= 0) all[idx] = u;
    }
    this._api.updateScene({ elements: all });
    this._api.refresh();
  }
}

const EditingService = new EditingServiceImpl();
export default EditingService;
