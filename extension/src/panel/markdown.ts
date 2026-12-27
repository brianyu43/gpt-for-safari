import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import type { WebCitation } from "../shared/protocol";

const AUTO_LANGS = ["javascript", "typescript", "python", "bash", "shell", "json", "xml", "css", "swift", "sql", "yaml", "markdown"];

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    // A response can't supply UI controls, remote media or extension links.
    html() { return ""; },
    image() { return ""; },
    table(header: string, body: string) {
      return `<div class="table-scroll"><table><thead>${header}</thead><tbody>${body}</tbody></table></div>`;
    },
    // marked v12 passes (code, infostring); newer versions pass a token object.
    code(arg: any, info?: string) {
      const text: string = typeof arg === "string" ? arg : String(arg?.text ?? "");
      const lang: string | undefined = (typeof arg === "string" ? info : arg?.lang)?.trim().split(/\s+/)[0] || undefined;
      const language = lang && hljs.getLanguage(lang) ? lang : undefined;
      let html: string;
      try {
        // Auto-detection is costly while a block is streaming: limit it to common languages and sizes.
        html = language
          ? hljs.highlight(text, { language }).value
          : text.length > 6000
            ? text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
            : hljs.highlightAuto(text, AUTO_LANGS).value;
      } catch {
        html = text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
      }
      const label = (language || "").replace(/[^a-z0-9+#-]/gi, "");
      return `<div class="code"><div class="code-head"><span>${label || "코드"}</span><button class="copy" data-copy>복사</button></div><pre><code class="hljs">${html}</code></pre></div>`;
    },
  } as any,
});

function publicLink(raw: string): URL | undefined {
  if (!/^https?:\/\//i.test(raw) || /[\s\\\u0000-\u001f]/.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url;
  } catch { /* Invalid link. */ }
}

export function webSources(citations: WebCitation[]) {
  const sources = new Map<string, { url: string; title: string; host: string }>();
  for (const citation of citations) {
    const link = publicLink(citation.url);
    if (!link || sources.has(link.href)) continue;
    const host = link.hostname.replace(/^www\./, "");
    sources.set(link.href, { url: link.href, title: citation.title || host, host });
  }
  return sources;
}

// Responses usually supplies a Markdown link already. For annotation-only
// spans insert a domain link after the claim, never replace the cited text.
function withInlineLinks(text: string, citations: WebCitation[]) {
  const chars = Array.from(text);
  const inserts = new Map<number, Set<string>>();
  for (const { url, end } of citations) {
    const link = publicLink(url);
    if (!link) continue;
    const at = end !== undefined && Number.isInteger(end) && end > 0 && end <= chars.length ? end : chars.length;
    const nearby = chars.slice(Math.max(0, at - url.length - 32), at + 8).join("");
    if ([url, link.href].some(href => nearby.includes("](" + href) || nearby.includes("<" + href + ">"))) continue;
    const group = inserts.get(at) ?? new Set<string>();
    const host = link.hostname.replace(/^www\./, "");
    group.add(" [" + host + "](<" + link.href.replaceAll("&", "&amp;") + ">)");
    inserts.set(at, group);
  }
  if (!inserts.size) return text;
  for (const [pos, links] of inserts) chars[pos - 1] += [...links].join("");
  return chars.join("");
}

DOMPurify.addHook("afterSanitizeAttributes", (node: Element) => {
  if (node.tagName === "A") {
    if (!publicLink(node.getAttribute("href") || "")) {
      node.removeAttribute("href");
      return;
    }
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

export function renderMarkdown(src: string, citations: WebCitation[] = []): string {
  const raw = marked.parse(src && citations.length ? withInlineLinks(src, citations) : src, { async: false }) as string;
  const clean = DOMPurify.sanitize(raw, {
    ALLOWED_TAGS: [
      "a", "blockquote", "br", "code", "del", "em", "hr", "li", "ol", "p", "pre", "strong",
      "table", "tbody", "td", "th", "thead", "tr", "ul", "h1", "h2", "h3", "h4", "h5", "h6",
      "button", "div", "span",
    ],
    ALLOWED_ATTR: ["href", "class", "data-copy", "start", "title"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  if (!citations.length) return clean;
  const sources = webSources(citations);
  const template = document.createElement("template");
  template.innerHTML = clean;
  for (const link of template.content.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const source = sources.get(link.href);
    if (!source) continue;
    link.className = "web-citation";
    link.title = source.title;
    if (!link.textContent?.trim()) link.textContent = source.host;
  }
  return template.innerHTML;
}
