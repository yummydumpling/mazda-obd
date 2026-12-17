// Renders the Markdown subset Claude uses into DOM nodes. Everything is set as text, so an answer
// can never inject HTML.
import { h } from './ui.js';

function inline(text) {
  const out = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s][^*]*)\*/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(h('code', {}, m[1]));
    else if (m[2] !== undefined) out.push(h('strong', {}, inline(m[2])));
    else out.push(h('em', {}, m[3]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out.filter((x) => x !== '');
}

const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

function list(lines) {
  // Group by indentation: deeper items belong to the item above them.
  const first = ITEM.exec(lines[0]);
  const indent = first[1].length;
  const el = h(first[2] ? 'ol' : 'ul', first[2] && first[2] !== '1' ? { start: first[2] } : {});
  let item = null;
  let nested = [];
  const flush = () => {
    if (nested.length) item.append(list(nested));
    nested = [];
  };
  for (const line of lines) {
    const m = ITEM.exec(line);
    if (m && m[1].length <= indent) {
      if (item) flush();
      item = h('li', {}, inline(m[3]));
      el.append(item);
    } else if (m || nested.length) nested.push(line);
    else item.append(' ', ...inline(line.trim()));
  }
  if (item) flush();
  return el;
}

export function markdown(text) {
  const out = h('div', { class: 'md' });
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.append(h('pre', {}, h('code', {}, code.join('\n'))));
      continue;
    }
    const head = /^(#{1,6})\s+(.*)$/.exec(line);
    if (head) {
      out.append(h(head[1].length <= 2 ? 'h3' : 'h4', {}, inline(head[2])));
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.append(h('hr'));
      i++;
      continue;
    }
    if (line.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] ?? '')) {
      const header = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      out.append(h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, header.map((c) => h('th', {}, inline(c))))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, inline(c)))))))));
      continue;
    }
    if (ITEM.test(line)) {
      const items = [];
      while (i < lines.length && (ITEM.test(lines[i]) || (/^\s+\S/.test(lines[i]) && !/^\s*```/.test(lines[i])) || (!lines[i].trim() && ITEM.test(lines[i + 1] ?? '')))) {
        if (lines[i].trim()) items.push(lines[i]);
        i++;
      }
      out.append(list(items));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !ITEM.test(lines[i]) && !/^(#{1,6}\s|\s*```)/.test(lines[i])) para.push(lines[i++].replace(/^>\s?/, ''));
    out.append(h('p', {}, inline(para.join(' '))));
  }
  return out;
}
