import type { NodeSpec } from './types';

export function newId(prefix = 'n'): string {
  const bytes = new Uint8Array(8);
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `${prefix}_` + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function goString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    switch (ch) {
      case '"': out += '\\"'; break;
      case '\\': out += '\\\\'; break;
      case '\n': out += '\\n'; break;
      case '\r': out += '\\r'; break;
      case '\t': out += '\\t'; break;
      case '\b': out += '\\b'; break;
      case '\f': out += '\\f'; break;
      default:
        if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
          if (code <= 0xffff) out += '\\u' + code.toString(16).padStart(4, '0');
          else out += '\\U' + code.toString(16).padStart(8, '0');
        } else {
          out += ch;
        }
    }
  }
  return out + '"';
}

export function goNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Object.is(value, -0) ? '0' : String(value);
}

export function goColor(hex: string): string {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  const a = full.length >= 8 ? parseInt(full.slice(6, 8), 16) : 255;
  if (a < 255) {
    const af = Math.round((a / 255) * 1000) / 1000;
    return `ui.RGBA(${r}, ${g}, ${b}, ${af})`;
  }
  return `ui.RGB(${r}, ${g}, ${b})`;
}

export function pascalCase(input: string, fallback = 'Item'): string {
  const parts = input.replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const raw = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('') || fallback;
  const valid = raw.replace(/[^A-Za-z0-9_]/g, '');
  const prefixed = /^[A-Za-z_]/.test(valid) ? valid : 'N' + valid;
  return prefixed.charAt(0).toUpperCase() + prefixed.slice(1);
}

export function isGoIdentifier(s: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !GO_KEYWORDS.has(s);
}

const GO_KEYWORDS = new Set([
  'break', 'default', 'func', 'interface', 'select', 'case', 'defer', 'go', 'map', 'struct',
  'chan', 'else', 'goto', 'package', 'switch', 'const', 'fallthrough', 'if', 'range', 'type',
  'continue', 'for', 'import', 'return', 'var'
]);

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function walkNodes(root: NodeSpec, visit: (node: NodeSpec, parent: NodeSpec | null, slotId: string | null, index: number) => void): void {
  const inner = (node: NodeSpec, parent: NodeSpec | null, slotId: string | null, index: number) => {
    visit(node, parent, slotId, index);
    for (const slot of node.slots ?? []) {
      slot.children.forEach((child, i) => inner(child, node, slot.id, i));
    }
  };
  inner(root, null, null, 0);
}

export function collectAllNodes(root: NodeSpec): NodeSpec[] {
  const out: NodeSpec[] = [];
  walkNodes(root, (n) => out.push(n));
  return out;
}
