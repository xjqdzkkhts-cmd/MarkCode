figma.showUI(__html__, {
  width: 640,
  height: 720,
  themeColors: true
});

async function run() {
  try {
    const selection = figma.currentPage.selection;

    if (selection.length === 0) {
      figma.ui.postMessage({
        type: "empty",
        message: "请选择一个 Frame、Group、Component 或图层集合。"
      });
      return;
    }

    const root = selection.length === 1
      ? selection[0]
      : createVirtualRoot(selection);
    const rootBounds = getNodeBounds(root);

    if (!rootBounds) {
      figma.ui.postMessage({
        type: "empty",
        message: "当前选区没有可读取的尺寸信息，请选择可见图层。"
      });
      return;
    }

    const tree = await serializeRoot(root, rootBounds);
    const markdown = renderMarkdown(tree);

    figma.ui.postMessage({
      type: "spec",
      markdown,
      summary: {
        name: tree.name,
        layerCount: flatten(tree.children).length,
        width: tree.geometry.width,
        height: tree.geometry.height
      }
    });
  } catch (error) {
    figma.ui.postMessage({
      type: "empty",
      message: `插件运行出错：${error && error.message ? error.message : String(error)}`
    });
  }
}

figma.ui.onmessage = (message) => {
  if (message.type === "refresh") run();
  if (message.type === "close") figma.closePlugin();
};

run();

function createVirtualRoot(nodes) {
  const boundsList = nodes
    .map((node) => node.absoluteBoundingBox)
    .filter(Boolean);

  if (boundsList.length === 0) {
    return { name: "Multiple Selection", type: "SELECTION", bounds: null, children: nodes };
  }

  const left = Math.min.apply(null, boundsList.map((bounds) => bounds.x));
  const top = Math.min.apply(null, boundsList.map((bounds) => bounds.y));
  const right = Math.max.apply(null, boundsList.map((bounds) => bounds.x + bounds.width));
  const bottom = Math.max.apply(null, boundsList.map((bounds) => bounds.y + bounds.height));

  return {
    name: "Multiple Selection",
    type: "SELECTION",
    bounds: {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    },
    children: nodes
  };
}

function getNodeBounds(node) {
  return node.bounds || node.absoluteBoundingBox || null;
}

async function serializeRoot(root, rootBounds) {
  const rootNode = root;
  const children = await Promise.all(getChildren(rootNode).map((child) => serializeNode(child, rootBounds, 0)));

  return {
    name: root.name,
    type: root.type,
    role: "canvas",
    geometry: geometryFor(root, rootBounds, rootBounds),
    style: readStyle(root),
    clipsContent: readClipsContent(root),
    coordinateModel: inferCoordinateModel(children, rootBounds),
    children
  };
}

async function serializeNode(node, rootBounds, depth) {
  const bounds = node.absoluteBoundingBox;
  const shouldUseSvg = shouldExportAsSvg(node);
  const item = {
    name: node.name,
    type: node.type,
    role: inferRole(node),
    depth,
    visible: node.visible,
    blendMode: readBlendMode(node),
    clipsContent: readClipsContent(node),
    opacity: readNumber(node.opacity, 1),
    geometry: bounds ? geometryFor(node, bounds, rootBounds) : null,
    style: readStyle(node),
    text: readText(node),
    svg: shouldUseSvg ? await exportNodeSvg(node) : null,
    children: []
  };

  if ("children" in node && !shouldUseSvg) {
    item.children = await Promise.all(node.children.map((child) => serializeNode(child, rootBounds, depth + 1)));
  }

  return item;
}

function geometryFor(node, bounds, rootBounds) {
  const rootCenterX = rootBounds.x + rootBounds.width / 2;
  const rootCenterY = rootBounds.y + rootBounds.height / 2;
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const localSize = getLocalSize(node, bounds);

  return {
    x: round(bounds.x - rootBounds.x),
    y: round(bounds.y - rootBounds.y),
    width: round(bounds.width),
    height: round(bounds.height),
    localWidth: localSize.width,
    localHeight: localSize.height,
    centerOffsetX: round(centerX - rootCenterX),
    centerOffsetY: round(centerY - rootCenterY)
  };
}

function getLocalSize(node, bounds) {
  const width = "width" in node && typeof node.width === "number" ? node.width : bounds.width;
  const height = "height" in node && typeof node.height === "number" ? node.height : bounds.height;

  return {
    width: round(width),
    height: round(height)
  };
}

function readStyle(node) {
  const style = {};

  if ("fills" in node && Array.isArray(node.fills)) {
    style.fills = node.fills.filter((paint) => paint.visible !== false).map(formatPaint);
  }

  if ("strokes" in node && Array.isArray(node.strokes)) {
    style.strokes = node.strokes.filter((paint) => paint.visible !== false).map(formatPaint);
  }

  if ("strokeWeight" in node) style.strokeWeight = readNumber(node.strokeWeight, null);
  if ("strokeAlign" in node) style.strokeAlign = node.strokeAlign || null;
  if ("dashPattern" in node && Array.isArray(node.dashPattern) && node.dashPattern.length) {
    style.dashPattern = node.dashPattern.map((value) => readNumber(value, 0));
  }
  if ("strokeCap" in node) style.strokeCap = node.strokeCap || null;
  if ("strokeJoin" in node) style.strokeJoin = node.strokeJoin || null;
  if ("strokeMiterLimit" in node) style.strokeMiterLimit = readNumber(node.strokeMiterLimit, null);
  style.localRotation = readNumber(node.rotation, 0);
  style.visualRotation = getVisualRotation(node);
  if ("cornerRadius" in node) style.cornerRadius = readNumber(node.cornerRadius, null);
  if ("topLeftRadius" in node) {
    const cssRadii = getCssReadyRadii(node);
    style.borderRadius = cssRadii.map(formatPx).join(" ");
  }

  if ("effects" in node && Array.isArray(node.effects)) {
    style.effects = node.effects.filter((effect) => effect.visible !== false).map(formatEffect);
  }

  return style;
}

function readText(node) {
  if (node.type !== "TEXT") return null;

  return {
    characters: node.characters,
    fontName: formatMixed(node.fontName),
    fontSize: formatMixed(node.fontSize),
    fontWeight: node.fontWeight ? formatMixed(node.fontWeight) : null,
    lineHeight: formatLineHeight(node.lineHeight),
    letterSpacing: formatLetterSpacing(node.letterSpacing),
    textAlignHorizontal: node.textAlignHorizontal,
    textAlignVertical: node.textAlignVertical
  };
}

function inferCoordinateModel(children, rootBounds) {
  const descendants = flatten(children).filter((node) => node.geometry);

  if (descendants.length === 0) return "absolute";

  const nearCenterCount = descendants.filter((node) =>
    Math.abs(node.geometry.centerOffsetX) <= rootBounds.width * 0.2 &&
    Math.abs(node.geometry.centerOffsetY) <= rootBounds.height * 0.2
  ).length;

  return nearCenterCount >= Math.ceil(descendants.length / 2) ? "center + offset" : "absolute";
}

function inferRole(node) {
  const name = node.name.toLowerCase();

  if (node.type === "TEXT") {
    if (name.includes("label") || name.includes("title") || name.includes("agent")) return "foreground text";
    return "text";
  }

  if (["RECTANGLE", "FRAME", "COMPONENT", "INSTANCE", "GROUP"].includes(node.type)) {
    const bounds = node.absoluteBoundingBox;
    const hasFill = "fills" in node && Array.isArray(node.fills) && node.fills.some((paint) => paint.visible !== false && paint.type !== "IMAGE");
    if (readClipsContent(node)) return "clipping viewport";
    if (hasFill && bounds && bounds.width > 80 && bounds.height > 40) return "surface/background";
    return "container";
  }

  if (["VECTOR", "BOOLEAN_OPERATION", "STAR", "ELLIPSE", "POLYGON", "LINE"].includes(node.type)) {
    return "vector/decoration";
  }

  return "element";
}

function readBlendMode(node) {
  return "blendMode" in node ? String(node.blendMode || "NORMAL") : "NORMAL";
}

function readClipsContent(node) {
  return "clipsContent" in node ? Boolean(node.clipsContent) : false;
}

function renderMarkdown(tree) {
  const layers = flatten(tree.children);
  const topLevelLayers = tree.children;
  const critical = inferCriticalSemantics(layers);

  return `# Selection: ${tree.name}

Intent:
${renderIntent(layers)}

Canvas:
- size: ${tree.geometry.width} x ${tree.geometry.height}
- coordinate model: ${tree.coordinateModel}
- background: transparent or inherited
${renderCanvasStyle(tree)}

Layer Order:
${renderLayerOrder(topLevelLayers)}

Critical Semantics:
${critical.length ? critical.map((line) => `- ${line}`).join("\n") : "- No special blend, mask, or overlapping semantics detected."}

Elements:
${layers.map(renderElement).join("\n\n")}

Suggested HTML/CSS:
\`\`\`html
<div class="selection">
${topLevelLayers.map((node) => {
  const label = node.text && node.text.characters ? node.text.characters : node.name;
  return `  <div class="${slug(node.name)}">${escapeHtml(label)}</div>`;
}).join("\n")}
</div>
\`\`\`
`;
}

function renderCanvasStyle(tree) {
  const lines = [];
  if (tree.clipsContent) lines.push("- clip content: true");
  const fills = tree.style && tree.style.fills ? tree.style.fills : [];
  if (fills.length) lines.push(`- fills: ${fills.join(", ")}`);
  if (tree.style && tree.style.borderRadius) lines.push(`- border radius: ${tree.style.borderRadius}`);
  else if (tree.style && tree.style.cornerRadius !== null && tree.style.cornerRadius !== undefined) {
    lines.push(`- border radius: ${formatPx(tree.style.cornerRadius)}`);
  }
  const effects = tree.style && tree.style.effects ? tree.style.effects : [];
  if (effects.length) lines.push(`- effects: ${effects.map(formatEffectSummary).join("; ")}`);
  return lines.length ? lines.join("\n") : "";
}

function renderIntent(layers) {
  const hasSurface = layers.some((node) => node.role === "surface/background");
  const hasText = layers.some((node) => node.type === "TEXT");
  const hasBlend = layers.some((node) => node.blendMode !== "NORMAL" && node.blendMode !== "PASS_THROUGH");
  const hasSvg = layers.some((node) => node.svg);

  const parts = [];
  if (hasSurface) parts.push("layered surface");
  if (hasText) parts.push("text content");
  if (hasBlend) parts.push("blend-mode visual treatment");
  if (hasSvg) parts.push("inline SVG artwork");

  return parts.length
    ? `A selected Figma composition with ${parts.join(", ")}.`
    : "A selected Figma composition converted into a Codex-readable design spec.";
}

function renderLayerOrder(nodes) {
  if (nodes.length === 0) return "- No child layers detected.";

  return nodes
    .map((node, index) => `${index + 1}. ${node.name} (${node.type}, ${node.role})`)
    .join("\n");
}

function inferCriticalSemantics(layers) {
  const notes = [];
  const blended = layers.filter((node) => node.blendMode !== "NORMAL" && node.blendMode !== "PASS_THROUGH");
  const effects = layers.filter((node) => node.style.effects && node.style.effects.length);
  const textLayers = layers.filter((node) => node.type === "TEXT");
  const surfaces = layers.filter((node) => node.role === "surface/background");
  const svgNodes = layers.filter((node) => node.svg);
  const clippingNodes = layers.filter((node) => node.clipsContent);

  blended.forEach((node) => {
    notes.push(`${node.name} uses ${node.blendMode} blend mode; preserve this as a critical visual effect.`);
  });

  effects.forEach((node) => {
    notes.push(`${node.name} has visual effects (${node.style.effects.map((effect) => effect.type).join(", ")}); preserve shadows/blurs when implementing.`);
  });

  if (textLayers.length && surfaces.length) {
    notes.push("Check layer order carefully: text and surfaces may overlap or intentionally cover each other.");
  }

  svgNodes.forEach((node) => {
    notes.push(`${node.name} is vector artwork; implement it as inline SVG instead of reconstructing from generic geometry.`);
  });

  clippingNodes.forEach((node) => {
    notes.push(`${node.name} clips its children; preserve this with overflow: hidden.`);
  });

  return dedupe(notes);
}

function renderElement(node) {
  const lines = [
    `- ${node.name}`,
    `  type: ${node.type}`,
    `  role: ${node.role}`,
    `  visible: ${node.visible}`,
    `  blend mode: ${node.blendMode}`,
    `  clip content: ${node.clipsContent}`
  ];

  if (node.geometry) {
    lines.push(`  geometry: ${node.geometry.width} x ${node.geometry.height}, top-left (${node.geometry.x}, ${node.geometry.y}), center + (${node.geometry.centerOffsetX}, ${node.geometry.centerOffsetY})`);
    lines.push(`  local size: ${node.geometry.localWidth} x ${node.geometry.localHeight}`);
  }

  if (node.style.localRotation) {
    lines.push(`  local rotation: ${node.style.localRotation}deg`);
    if (node.type === "TEXT") {
      lines.push(`  css rotation hint: rotate(${-node.style.localRotation}deg)`);
    }
  }
  if (node.style.visualRotation && node.style.visualRotation !== node.style.localRotation) {
    lines.push(`  visual rotation: ${signedRotation(node.style.visualRotation)}deg`);
    lines.push("  implementation note: visual rotation may be inherited from a parent transform; do not apply it to this layer unless the element itself is visually rotated.");
  }
  if ((node.style.localRotation || node.style.visualRotation) && node.geometry) {
    lines.push("  implementation note: use local size for CSS width/height; absolute geometry is the rotated bounding box.");
  }

  if (node.svg) {
    lines.push("  implementation: inline SVG preferred");
    lines.push("  svg:");
    lines.push("  ```svg");
    lines.push(indentMultiline(node.svg.trim(), "  "));
    lines.push("  ```");
    return lines.join("\n");
  }

  if (node.text) {
    lines.push(`  text: "${escapeMarkdown(node.text.characters)}"`);
    lines.push(`  font: ${node.text.fontName}, ${node.text.fontSize}px`);
    if (node.text.lineHeight) lines.push(`  line height: ${node.text.lineHeight}`);
  }

  const fills = node.style.fills || [];
  if (fills.length) lines.push(`  fills: ${fills.join(", ")}`);

  const strokes = node.style.strokes || [];
  if (strokes.length) {
    lines.push(`  strokes: ${strokes.join(", ")}`);
    if (node.style.strokeWeight !== null && node.style.strokeWeight !== undefined) {
      lines.push(`  stroke weight: ${formatPx(node.style.strokeWeight)}`);
    }
    if (node.style.strokeAlign) lines.push(`  stroke align: ${node.style.strokeAlign}`);
    if (node.style.dashPattern) lines.push(`  dash pattern: ${node.style.dashPattern.join(", ")}`);
    if (node.style.strokeCap) lines.push(`  stroke cap: ${node.style.strokeCap}`);
    if (node.style.strokeJoin) lines.push(`  stroke join: ${node.style.strokeJoin}`);
    if (node.style.strokeMiterLimit !== null && node.style.strokeMiterLimit !== undefined) {
      lines.push(`  stroke miter limit: ${node.style.strokeMiterLimit}`);
    }
  }

  if (node.style.borderRadius) lines.push(`  border radius: ${node.style.borderRadius}`);
  else if (node.style.cornerRadius !== null && node.style.cornerRadius !== undefined) lines.push(`  border radius: ${formatPx(node.style.cornerRadius)}`);

  const effects = node.style.effects || [];
  if (effects.length) lines.push(`  effects: ${effects.map(formatEffectSummary).join("; ")}`);

  return lines.join("\n");
}

function getChildren(node) {
  return "children" in node ? Array.from(node.children) : [];
}

function flatten(nodes) {
  const result = [];
  nodes.forEach((node) => {
    result.push(node);
    if (node.children && node.children.length) {
      flatten(node.children).forEach((child) => result.push(child));
    }
  });
  return result;
}

function formatPaint(paint) {
  if (paint.type === "SOLID") {
    return rgba(paint.color, paint.opacity === undefined ? 1 : paint.opacity);
  }

  if (paint.type && paint.type.includes("GRADIENT")) return paint.type.toLowerCase();
  if (paint.type === "IMAGE") return "image fill";
  return String(paint.type || "unknown paint").toLowerCase();
}

function shouldExportAsSvg(node) {
  const svgTypes = ["VECTOR", "BOOLEAN_OPERATION", "STAR", "POLYGON", "LINE"];
  if (svgTypes.includes(node.type)) return true;

  if (node.type === "GROUP") {
    const children = getChildren(node);
    if (!children.length) return false;
    return children.every((child) => isVectorOnlyTree(child));
  }

  return false;
}

function isVectorOnlyTree(node) {
  const svgTypes = ["VECTOR", "BOOLEAN_OPERATION", "STAR", "POLYGON", "LINE", "ELLIPSE"];
  if (svgTypes.includes(node.type)) return true;
  if ("children" in node) {
    const children = getChildren(node);
    return children.length > 0 && children.every((child) => isVectorOnlyTree(child));
  }
  return false;
}

async function exportNodeSvg(node) {
  try {
    const bytes = await node.exportAsync({ format: "SVG" });
    return bytesToString(bytes);
  } catch (error) {
    return `<!-- SVG export failed: ${error && error.message ? error.message : String(error)} -->`;
  }
}

function bytesToString(bytes) {
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder("utf-8").decode(bytes);
  }

  let result = "";
  const chunkSize = 8192;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.slice(index, index + chunkSize);
    result += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return result;
}

function indentMultiline(value, prefix) {
  return String(value)
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

function getCssReadyRadii(node) {
  const topLeft = readNumber(node.topLeftRadius, 0);
  const topRight = readNumber(node.topRightRadius, 0);
  const bottomRight = readNumber(node.bottomRightRadius, 0);
  const bottomLeft = readNumber(node.bottomLeftRadius, 0);
  const rotation = getVisualRotation(node);

  if (rotation === 90) return [bottomLeft, topLeft, topRight, bottomRight];
  if (rotation === 180) return [bottomRight, bottomLeft, topLeft, topRight];
  if (rotation === 270) return [bottomLeft, topLeft, topRight, bottomRight];

  return [topLeft, topRight, bottomRight, bottomLeft];
}

function getVisualRotation(node) {
  let rotation = 0;

  if ("rotation" in node && typeof node.rotation === "number") {
    rotation = node.rotation;
  } else if ("relativeTransform" in node && node.relativeTransform) {
    const transform = node.relativeTransform;
    rotation = Math.atan2(transform[1][0], transform[0][0]) * 180 / Math.PI;
  }

  const normalized = ((Math.round(rotation) % 360) + 360) % 360;
  if (Math.abs(normalized - 90) <= 1) return 90;
  if (Math.abs(normalized - 180) <= 1) return 180;
  if (Math.abs(normalized - 270) <= 1) return 270;
  return 0;
}

function signedRotation(rotation) {
  return rotation > 180 ? rotation - 360 : rotation;
}

function formatPx(value) {
  return `${round(value)}px`;
}

function formatEffect(effect) {
  return {
    type: effect.type,
    radius: readNumber(effect.radius, null),
    offset: effect.offset ? { x: round(effect.offset.x), y: round(effect.offset.y) } : null,
    color: effect.color ? rgba(effect.color, effect.color.a === undefined ? 1 : effect.color.a) : null,
    blendMode: effect.blendMode || null
  };
}

function formatEffectSummary(effect) {
  const parts = [effect.type.toLowerCase()];
  if (effect.radius !== null) parts.push(`radius ${effect.radius}`);
  if (effect.offset) parts.push(`offset (${effect.offset.x}, ${effect.offset.y})`);
  if (effect.color) parts.push(effect.color);
  return parts.join(", ");
}

function rgba(color, opacity) {
  const alpha = color.a !== undefined ? color.a : opacity;
  return `rgba(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}, ${round(alpha)})`;
}

function formatMixed(value) {
  if (value === figma.mixed) return "mixed";
  if (typeof value === "object" && value) {
    if ("family" in value && "style" in value) return `${value.family} ${value.style}`;
    return JSON.stringify(value);
  }
  return String(value);
}

function formatLineHeight(lineHeight) {
  if (!lineHeight || lineHeight === figma.mixed) return null;
  if (lineHeight.unit === "AUTO") return "auto";
  return `${round(lineHeight.value)}${lineHeight.unit === "PIXELS" ? "px" : "%"}`;
}

function formatLetterSpacing(letterSpacing) {
  if (!letterSpacing || letterSpacing === figma.mixed) return null;
  return `${round(letterSpacing.value)}${letterSpacing.unit === "PIXELS" ? "px" : "%"}`;
}

function readNumber(value, fallback) {
  if (value === figma.mixed || value === undefined || value === null) return fallback;
  return typeof value === "number" ? round(value) : fallback;
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function slug(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "layer";
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeMarkdown(value) {
  return String(value).replace(/"/g, '\\"');
}

function dedupe(values) {
  return Array.from(new Set(values));
}
