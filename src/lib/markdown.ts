import { Marked } from "marked";

/**
 * Markdown → HTML for documents, shown with dangerouslySetInnerHTML on both portals.
 *
 * Everything that reaches the HTML is escaped unless it is markup this file writes itself:
 * - raw HTML in the source (block or inline) is escaped, never rendered;
 * - link text is rendered from its tokens, so it gets the same escaping as normal text
 *   (before 0.4.1 it was output raw: `[<img src=x onerror=…>](https://a)` ran script, D-023);
 * - attribute values (href, src, title, alt) escape `"` and `'` as well as `& < >`;
 * - only http(s), mailto, tel and same-site paths are allowed as link targets, only http(s)
 *   for images. Anything else becomes "#" (links) or plain alt text (images).
 * Template variables are made literal before they reach this renderer (`renderTemplate`).
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Link targets we allow. Same-site paths must not be protocol-relative ("//x", "/\x"). */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^(https?:|mailto:|tel:)/i.test(h)) return h;
  if (h.startsWith("/") && !h.startsWith("//") && !h.startsWith("/\\")) return h;
  return null;
}

const md = new Marked({ gfm: true, breaks: true });
md.use({
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const target = safeHref(href) ?? "#";
      const inner = this.parser.parseInline(tokens);
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(target)}"${t} target="_blank" rel="noreferrer noopener">${inner}</a>`;
    },
    image({ href, title, text }) {
      const h = href.trim();
      if (!/^https?:/i.test(h)) return escapeHtml(text);
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      return `<img src="${escapeHtml(h)}" alt="${escapeHtml(text)}"${t} loading="lazy" referrerpolicy="no-referrer">`;
    },
  },
});

export function renderMarkdown(src: string): string {
  return md.parse(src, { async: false }) as string;
}
