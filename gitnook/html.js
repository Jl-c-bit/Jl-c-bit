// Templates escape every value unless it is already Html, so user content
// can't inject markup by accident.
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Html(s);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (v) => Array.isArray(v) ? v.map(show).join('')
  : v instanceof Html ? v.s : v === null || v === undefined || v === false ? '' : esc(v);
export const html = (parts, ...vals) =>
  new Html(parts.reduce((out, p, i) => out + show(vals[i - 1]) + p));

function inline(text) {
  const code = [];
  return esc(text.replace(/\0/g, ''))
    .replace(/`([^`]+)`/g, (_, c) => `\0${code.push(c) - 1}\0`)
    .replace(/!?\[([^\]]*)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      (_, t, u) => `<a href="${u}" rel="nofollow noopener">${t || u}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\0(\d+)\0/g, (_, i) => `<code>${code[i]}</code>`);
}

// A small, safe Markdown subset: headings, lists, quotes, code, links, emphasis.
export function markdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const special = /^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s|\s*$)/;
  let out = '';
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    let m;
    if (/^```/.test(line)) {
      const body = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out += `<pre><code>${esc(body.join('\n'))}</code></pre>`;
    } else if ((m = /^(#{1,6})\s+(.*)/.exec(line))) {
      out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`;
      i++;
    } else if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      out += '<hr>';
      i++;
    } else if (/^>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^>/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ''));
      out += `<blockquote><p>${inline(body.join('\n'))}</p></blockquote>`;
    } else if ((m = /^\s*([-*+]|\d+[.)])\s+/.exec(line))) {
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
      out += `<${tag}>`;
      for (; i < lines.length && (m = /^\s*([-*+]|\d+[.)])\s+(.*)/.exec(lines[i])); i++) out += `<li>${inline(m[2])}</li>`;
      out += `</${tag}>`;
    } else if (!line.trim()) {
      i++;
    } else {
      const body = [line];
      for (i++; i < lines.length && !special.test(lines[i]); i++) body.push(lines[i]);
      out += `<p>${inline(body.join('\n'))}</p>`;
    }
  }
  return raw(out);
}
