/** Rendered selection -> native plain text and resource-free rich HTML.
 * HTML sanitization adapted from t3code's markdown-clipboard.ts (MIT).
 */
export interface ClipboardNode {
  readonly tag: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly children?: readonly ClipboardNode[];
  readonly math?: "inline" | "block";
  readonly pre?: true;
}

export interface ClipboardPayload {
  readonly text: string;
  readonly html: string | null;
}

export const MATH_COPY_FORMATS = ["standard", "double", "raw"] as const;
export type MathCopyFormat = (typeof MATH_COPY_FORMATS)[number];

export function formatCopiedMath(tex: string, display: boolean, format: MathCopyFormat = "standard"): string {
  if (tex.trim() === "") return "";
  if (format === "raw") return tex;
  if (display && (tex.includes("\n") || /^\s|\s$/.test(tex))) return `$$\n${tex}\n$$`;
  if (display || format === "double") return tex.includes("\n") ? `$$\n${tex}\n$$` : `$$${tex}$$`;
  return `$${tex}$`;
}

const OMIT = new Set(["BUTTON", "INPUT", "TEXTAREA", "SELECT", "SCRIPT", "STYLE", "TEMPLATE", "SVG", "IFRAME", "OBJECT", "EMBED", "LINK", "META"]);
const HTML_TAGS = new Set(["P", "BR", "HR", "PRE", "CODE", "STRONG", "B", "EM", "I", "DEL", "S", "A", "UL", "OL", "LI", "BLOCKQUOTE", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "H1", "H2", "H3", "H4", "H5", "H6"]);
const OMIT_CLASSES = new Set(["markdown-code-header", "markdown-code-error", "hl-note", "chat-turn-meta", "chat-meta", "sr-only"]);
const DOUBLE_BREAK_TAGS = new Set(["P", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);
const SINGLE_BREAK_TAGS = new Set(["DIV", "LI", "TR", "UL", "OL", "TABLE", "THEAD", "TBODY", "HR", "SECTION", "ARTICLE", "DETAILS", "SUMMARY"]);
const MATH_SELECTOR = ".markdown-math, .markdown-math-display";
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const RANGE_START_TO_START = 0;
const RANGE_END_TO_END = 2;

const attr = (node: ClipboardNode, name: string): string | undefined => node.attrs?.[name];
const children = (node: ClipboardNode): readonly ClipboardNode[] => node.children ?? [];
const visible = (node: ClipboardNode): boolean => (!OMIT.has(node.tag) || (node.tag === "BUTTON" && (attr(node, "class") ?? "").split(/\s+/).some((name) => name === "markdown-file" || name === "chat-tool-file-link"))) && attr(node, "aria-hidden") !== "true" && attr(node, "hidden") !== "until-found" && !(attr(node, "class") ?? "").split(/\s+/).some((name) => OMIT_CLASSES.has(name));
const escapeHtml = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const isElement = (node: Node | null): node is Element => node !== null && node.nodeType === 1;
const isText = (node: Node | null): node is Text => node !== null && node.nodeType === 3;

/** Rebuild, rather than scrub arbitrary HTML: attributes cannot smuggle resources or handlers. */
function richHtml(node: ClipboardNode, inPre = false): string {
  if (!visible(node)) return "";
  if (node.math !== undefined) {
    const escaped = escapeHtml(node.text ?? "");
    return node.math === "block"
      ? `<p style="white-space:pre-wrap">${escaped.replaceAll("\n", "<br>")}</p>`
      : `<span style="white-space:pre-wrap">${escaped}</span>`;
  }
  if (node.text !== undefined) {
    const escaped = escapeHtml(node.text);
    return !inPre && node.pre === true
      ? `<span style="white-space:pre-wrap">${escaped.replaceAll("\n", "<br>")}</span>`
      : escaped;
  }
  if (node.tag === "IMG") return escapeHtml(attr(node, "alt") ?? "");
  const childPre = inPre || node.tag === "PRE";
  const content = children(node).map((child) => richHtml(child, childPre)).join("");
  if (!HTML_TAGS.has(node.tag)) return content;
  const tag = node.tag.toLowerCase();
  let attributes = "";
  const href = attr(node, "href");
  if (node.tag === "A" && href && /^(https?:\/\/|mailto:)/i.test(href)) attributes = ` href="${escapeHtml(href)}"`;
  const start = attr(node, "start");
  if (node.tag === "OL" && start && /^\d+$/.test(start)) attributes = ` start="${start}"`;
  const value = attr(node, "value");
  if (node.tag === "LI" && value && /^\d+$/.test(value)) attributes = ` value="${value}"`;
  return node.tag === "BR" || node.tag === "HR" ? `<${tag}>` : `<${tag}${attributes}>${content}</${tag}>`;
}

export function renderedClipboardPayload(nodes: readonly ClipboardNode[], text: string): ClipboardPayload & { readonly html: string } {
  return { text, html: nodes.map((node) => richHtml(node)).join("") };
}

function plainTextFromNodes(nodes: readonly ClipboardNode[]): string {
  let out = "";
  let pendingBreaks = 0;
  let hadBlockBreak = false;
  let rawFloor = 0;

  const trimTrailingSpace = () => {
    let end = out.length;
    while (end > rawFloor && (out[end - 1] === " " || out[end - 1] === "\t")) end--;
    if (end < out.length) out = out.slice(0, end);
  };

  const flushBreaks = () => {
    if (pendingBreaks === 0) return;
    if (out.length > 0) {
      trimTrailingSpace();
      const existing = out.endsWith("\n\n") ? 2 : out.endsWith("\n") ? 1 : 0;
      if (pendingBreaks > existing) out += "\n".repeat(pendingBreaks - existing);
      hadBlockBreak = true;
    }
    pendingBreaks = 0;
  };

  const emitRaw = (value: string) => {
    if (value.length === 0) return;
    flushBreaks();
    out += value;
    rawFloor = out.length;
    hadBlockBreak = false;
  };

  const emitCollapsed = (value: string) => {
    let collapsed = value.replace(/[ \t\r\n\f]+/g, " ");
    if (pendingBreaks > 0 || hadBlockBreak) collapsed = collapsed.replace(/^ /, "");
    if (collapsed.length === 0) return;
    flushBreaks();
    if (out.length > rawFloor && collapsed.startsWith(" ") && out.endsWith(" ")) collapsed = collapsed.slice(1);
    out += collapsed;
    hadBlockBreak = false;
  };

  const walk = (node: ClipboardNode, preserve: boolean) => {
    if (!visible(node)) return;
    if (node.math !== undefined) {
      if (node.math === "block" && out.length > 0) pendingBreaks = Math.max(pendingBreaks, 2);
      emitRaw(node.text ?? "");
      if (node.math === "block" && out.length > 0) pendingBreaks = Math.max(pendingBreaks, 2);
      return;
    }
    if (node.text !== undefined) {
      if (preserve || node.pre === true) emitRaw(node.text);
      else emitCollapsed(node.text);
      return;
    }
    if (node.tag === "BR") {
      if (out.length > 0 || pendingBreaks > 0) {
        flushBreaks();
        out += "\n";
        rawFloor = out.length;
        hadBlockBreak = true;
      }
      return;
    }
    if (node.tag === "IMG") {
      emitCollapsed(attr(node, "alt") ?? "");
      return;
    }
    const breakCount = DOUBLE_BREAK_TAGS.has(node.tag) ? 2 : SINGLE_BREAK_TAGS.has(node.tag) ? 1 : 0;
    if (breakCount > 0 && out.length > 0) pendingBreaks = Math.max(pendingBreaks, breakCount);
    const nextPreserve = preserve || node.tag === "PRE" || node.pre === true;
    if (node.tag === "TR") {
      let cellIndex = 0;
      for (const child of children(node)) {
        if (child.tag === "TD" || child.tag === "TH") {
          if (cellIndex > 0) {
            flushBreaks();
            trimTrailingSpace();
            out += "\t";
            rawFloor = out.length;
            hadBlockBreak = true;
          }
          for (const grandchild of children(child)) walk(grandchild, nextPreserve);
          cellIndex++;
        } else {
          walk(child, nextPreserve);
        }
      }
    } else {
      for (const child of children(node)) walk(child, nextPreserve);
    }
    if (breakCount > 0 && out.length > 0) pendingBreaks = Math.max(pendingBreaks, breakCount);
  };

  for (const node of nodes) walk(node, false);
  return out;
}

function elementAttrs(element: Element): Record<string, string> {
  return Object.fromEntries([...element.attributes].map((entry) => [entry.name, entry.value]));
}

function fromDom(node: Node): ClipboardNode {
  if (!isElement(node)) return { tag: "", text: isText(node) ? node.textContent ?? "" : "", children: [...node.childNodes].map(fromDom) };
  return { tag: node.tagName, attrs: elementAttrs(node), children: [...node.childNodes].map(fromDom) };
}

function withRawToolPaths<T>(selection: Selection, scope: ParentNode, read: (grew: boolean) => T): T {
  const grown: { text: Text; head: number }[] = [];
  try {
    for (const label of scope.querySelectorAll<HTMLElement>("[data-raw-path]")) {
      const text = label.firstChild;
      const raw = label.dataset["rawPath"] ?? "";
      if (!isText(text) || label.childNodes.length !== 1 || text.data === raw || !raw.endsWith(text.data)) continue;
      const whole = [...Array(selection.rangeCount).keys()].some((index) => {
        const range = selection.getRangeAt(index);
        return range.comparePoint(text, 0) === 0 && range.comparePoint(text, text.length) === 0;
      });
      if (!whole || label.getClientRects().length === 0 || getComputedStyle(label).visibility !== "visible") continue;
      const head = raw.slice(0, raw.length - text.data.length);
      text.insertData(0, head);
      grown.push({ text, head: head.length });
    }
    return read(grown.length > 0);
  } finally {
    for (const { text, head } of grown) text.deleteData(0, head);
  }
}

function inClosedDetails(element: Element): boolean {
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    const parent: Element | null = current.parentElement;
    if (parent !== null && parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
      let firstSummary: Element | null = null;
      for (const child of parent.children) {
        if (child.tagName === "SUMMARY") { firstSummary = child; break; }
      }
      if (current !== firstSummary) return true;
    }
  }
  return false;
}

function isContainerRendered(element: Element): boolean {
  if (element.closest("[hidden]") !== null || inClosedDetails(element)) return false;
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    if (getComputedStyle(current).display === "none") return false;
  }
  if (getComputedStyle(element).display !== "contents" && document.documentElement.getClientRects().length > 0 && element.getClientRects().length === 0) return false;
  return true;
}

function isLeafVisible(element: Element | null): boolean {
  if (element === null || !isContainerRendered(element)) return false;
  const visibility = getComputedStyle(element).visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

function isSelectable(element: Element | null): boolean {
  for (let current = element; current !== null; current = current.parentElement) {
    const style = getComputedStyle(current);
    const value = style.userSelect || style.getPropertyValue("-webkit-user-select");
    if (value === "text" || value === "all") return true;
    if (value === "none") return false;
  }
  return true;
}

type MathInfo = { readonly tex: string; readonly display: boolean };

function mathInfo(element: Element, cache?: Map<Element, MathInfo | null>): MathInfo | null {
  if (cache?.has(element)) return cache.get(element) ?? null;
  if (!element.classList.contains("markdown-math") && !element.classList.contains("markdown-math-display")) return null;
  const tex = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  const info = tex === undefined || tex === null ? null : { tex, display: element.classList.contains("markdown-math-display") };
  cache?.set(element, info);
  return info;
}

const mathVisual = (element: Element): Element => element.querySelector(".katex-html") ?? element;

function rangeSelectsElement(range: Range, element: Element): boolean {
  if (!range.intersectsNode(element)) return false;
  const bounds = document.createRange();
  bounds.selectNodeContents(element);
  const startsBeforeOrAt = range.compareBoundaryPoints(RANGE_START_TO_START, bounds) <= 0;
  const endsAfterOrAt = range.compareBoundaryPoints(RANGE_END_TO_END, bounds) >= 0;
  if (startsBeforeOrAt && endsAfterOrAt) return true;
  const intersection = document.createRange();
  if (startsBeforeOrAt) intersection.setStart(element, 0);
  else intersection.setStart(range.startContainer, range.startOffset);
  if (endsAfterOrAt) intersection.setEnd(element, element.childNodes.length);
  else intersection.setEnd(range.endContainer, range.endOffset);
  // KaTeX inserts U+200B spacers (e.g. `.vlist-s` after a fraction numerator) that carry no glyph.
  return !intersection.collapsed && intersection.toString().replace(ZERO_WIDTH, "").length > 0;
}

function preservesWhiteSpace(element: Element | null): boolean {
  if (element === null) return false;
  const value = getComputedStyle(element).whiteSpace;
  return value === "pre" || value === "pre-wrap" || value === "break-spaces";
}

function extractMath(element: Element, range: Range, mathFormat: MathCopyFormat, cache: Map<Element, MathInfo | null>, info = mathInfo(element, cache)): ClipboardNode | null {
  if (info === null || !isLeafVisible(element) || !isSelectable(element)) return null;
  if (!rangeSelectsElement(range, mathVisual(element))) return null;
  const formatted = formatCopiedMath(info.tex, info.display, mathFormat);
  if (formatted === "") return null;
  return { tag: "", text: formatted, math: info.display ? "block" : "inline" };
}

function extractNode(node: Node, range: Range, mathFormat: MathCopyFormat, cache: Map<Element, MathInfo | null>): ClipboardNode | null {
  if (isText(node)) {
    if (!range.intersectsNode(node) || !isLeafVisible(node.parentElement) || !isSelectable(node.parentElement)) return null;
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.length;
    const slice = node.data.slice(start, end);
    if (slice.length === 0) return null;
    return preservesWhiteSpace(node.parentElement) ? { tag: "", text: slice, pre: true } : { tag: "", text: slice };
  }
  if (!isElement(node) || !range.intersectsNode(node)) return null;
  if (node.tagName === "BR") {
    if (node.getAttribute("hidden") === "until-found" || !isContainerRendered(node.parentElement ?? node)) return null;
    return { tag: "BR", attrs: elementAttrs(node) };
  }
  const attrs = elementAttrs(node);
  const candidate: ClipboardNode = { tag: node.tagName, attrs };
  if (!visible(candidate) || !isContainerRendered(node)) return null;
  const info = mathInfo(node, cache);
  if (info !== null) return extractMath(node, range, mathFormat, cache, info);
  if (node.tagName === "IMG") return isLeafVisible(node) && isSelectable(node) ? candidate : null;
  if (node.tagName === "HR") return candidate;

  const rawPath = (node as HTMLElement).dataset?.["rawPath"];
  const onlyChild = node.childNodes.length === 1 ? node.firstChild : null;
  if (rawPath !== undefined && isText(onlyChild) && onlyChild.data !== rawPath && rawPath.endsWith(onlyChild.data)
    && isLeafVisible(node) && isSelectable(node)
    && range.comparePoint(onlyChild, 0) === 0 && range.comparePoint(onlyChild, onlyChild.length) === 0) {
    return { tag: node.tagName, attrs, children: [{ tag: "", text: rawPath }] };
  }

  const first = range.startContainer === node ? range.startOffset : 0;
  const last = range.endContainer === node ? range.endOffset : node.childNodes.length;
  const extracted: ClipboardNode[] = [];
  for (let index = first; index < last; index++) {
    const child = extractNode(node.childNodes[index]!, range, mathFormat, cache);
    if (child !== null) extracted.push(child);
  }
  if (extracted.length === 0 && node.tagName !== "TD" && node.tagName !== "TH") return null;
  return preservesWhiteSpace(node) ? { tag: node.tagName, attrs, children: extracted, pre: true } : { tag: node.tagName, attrs, children: extracted };
}

function wrapInMarkdownAncestors(nodes: readonly ClipboardNode[], start: Element | null): readonly ClipboardNode[] {
  if (nodes.length === 0 || !start?.closest(".markdown")) return nodes;
  let wrapped = nodes;
  for (let current: Element | null = start; current && !current.classList.contains("markdown"); current = current.parentElement) {
    wrapped = [{ tag: current.tagName, attrs: elementAttrs(current), children: wrapped }];
  }
  return wrapped;
}

function extractRange(range: Range, mathFormat: MathCopyFormat, cache: Map<Element, MathInfo | null>): { plain: readonly ClipboardNode[]; rich: readonly ClipboardNode[] } {
  const ancestor = range.commonAncestorContainer;
  const ancestorEl = isElement(ancestor) ? ancestor : ancestor.parentElement;
  const enclosingMath = ancestorEl?.closest(MATH_SELECTOR) ?? null;
  if (enclosingMath !== null) {
    const math = extractMath(enclosingMath, range, mathFormat, cache);
    const leaves = math === null ? [] : [math];
    return { plain: leaves, rich: wrapInMarkdownAncestors(leaves, enclosingMath.parentElement) };
  }
  const node = extractNode(ancestor, range, mathFormat, cache);
  const nodes = node === null ? [] : [node];
  return { plain: nodes, rich: wrapInMarkdownAncestors(nodes, ancestor.parentElement) };
}

function selectionRanges(selection: Selection): Range[] {
  const ranges: Range[] = [];
  for (let index = 0; index < selection.rangeCount; index++) ranges.push(selection.getRangeAt(index));
  return ranges;
}

function selectionTouchesMath(ranges: readonly Range[], scope: ParentNode, requireSelected: boolean, cache: Map<Element, MathInfo | null>): boolean {
  for (const element of scope.querySelectorAll(MATH_SELECTOR)) {
    if (!ranges.some((range) => range.intersectsNode(element))) continue;
    if (mathInfo(element, cache) === null) continue;
    if (!requireSelected) return true;
    if (isLeafVisible(element) && isSelectable(element) && ranges.some((range) => rangeSelectsElement(range, mathVisual(element)))) return true;
  }
  return false;
}

/**
 * Plain-text extraction for a single range when it intersects rendered KaTeX; returns null
 * otherwise so callers keep native `selection.toString()`.
 */
export function chatMathRangeText(range: Range, root: Element, mathFormat: MathCopyFormat = "standard"): string | null {
  if (range.collapsed) return null;
  const ranges = [range];
  const mathCache = new Map<Element, MathInfo | null>();
  if (!selectionTouchesMath(ranges, root, false, mathCache)) return null;
  return plainTextFromNodes(extractRange(range, mathFormat, mathCache).plain);
}

/**
 * Claim ranges wholly in this chat. A selection reaching past it (Select All, a drag out of the
 * chat) is claimed only when it takes a shown, shortened tool-file label whole or a rendered math
 * expression, so the copy carries clean text; any other keeps native copy, as composer fields and
 * the terminal do. That claim is the browser's plain text alone: rebuilding HTML from the whole
 * page would carry what the plain text leaves out (a composer's unsent draft, a hidden chat).
 */
export function chatSelectionClipboardPayload(selection: Selection, root: Element, mathFormat: MathCopyFormat = "standard"): ClipboardPayload | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const ranges = selectionRanges(selection);
  const mathCache = new Map<Element, MathInfo | null>();
  for (const range of ranges) {
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
      // a selection with no part in this chat is another chat's (which copies it with its HTML),
      // or the page's: whichever chat's listener runs first must not take it over
      if (!ranges.some((other) => other.intersectsNode(root))) return null;
      if (selectionTouchesMath(ranges, document, true, mathCache)) {
        const text = ranges.map((part) => plainTextFromNodes(extractRange(part, mathFormat, mathCache).plain)).join("");
        return { text, html: null };
      }
      return withRawToolPaths(selection, document, (grew) => grew ? { text: selection.toString(), html: null } : null);
    }
  }
  if (!selectionTouchesMath(ranges, root, false, mathCache)) {
    return withRawToolPaths(selection, root, () => selectionPayload(selection));
  }
  const richNodes: ClipboardNode[] = [];
  const plainParts: string[] = [];
  for (const range of ranges) {
    const ancestor = range.commonAncestorContainer;
    const element = isElement(ancestor) ? ancestor : ancestor.parentElement;
    if (element?.closest("input, textarea, [contenteditable=true]")) return null;
    const extracted = extractRange(range, mathFormat, mathCache);
    plainParts.push(plainTextFromNodes(extracted.plain));
    richNodes.push(...extracted.rich);
  }
  return renderedClipboardPayload(richNodes, plainParts.join(""));
}

function selectionPayload(selection: Selection): ClipboardPayload | null {
  const nodes: ClipboardNode[] = [];
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index);
    const ancestor = range.commonAncestorContainer;
    const element = isElement(ancestor) ? ancestor : ancestor.parentElement;
    if (element?.closest("input, textarea, [contenteditable=true]")) return null;
    const container = document.createElement("div");
    container.append(range.cloneContents());
    // cloneContents drops the common ancestor and all its formatting.
    let wrapped: Node = container;
    if (element?.closest(".markdown")) {
      for (let current: Element | null = element; current && !current.classList.contains("markdown"); current = current.parentElement) {
        const wrapper = current.cloneNode(false);
        while (wrapped.firstChild) wrapper.appendChild(wrapped.firstChild);
        const parent = document.createElement("div");
        parent.appendChild(wrapper);
        wrapped = parent;
      }
    }
    nodes.push(...[...wrapped.childNodes].map(fromDom));
  }
  const text = selection.toString();
  // An image-only range can have no plain text; still intercept it so native copy cannot
  // bypass the resource-free HTML representation.
  return renderedClipboardPayload(nodes, text);
}
