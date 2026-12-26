import { goColor, goNumber, goString } from '../utils';
import type { PropertySpec, ValueType } from './types';

export const ICON_EXPRS: Record<string, string> = {
  menu: 'gfx.Icon{ViewBox: 24, Stroke: 2, Cap: gfx.CapRound, Join: gfx.JoinRound, Commands: []gfx.PathCommand{gfx.MoveTo(4, 6), gfx.LineTo(20, 6), gfx.MoveTo(4, 12), gfx.LineTo(20, 12), gfx.MoveTo(4, 18), gfx.LineTo(20, 18)}}',
  plus: 'gfx.Icon{ViewBox: 24, Stroke: 2, Cap: gfx.CapRound, Join: gfx.JoinRound, Commands: []gfx.PathCommand{gfx.MoveTo(12, 5), gfx.LineTo(12, 19), gfx.MoveTo(5, 12), gfx.LineTo(19, 12)}}',
  close: 'gfx.Icon{ViewBox: 24, Stroke: 2, Cap: gfx.CapRound, Join: gfx.JoinRound, Commands: []gfx.PathCommand{gfx.MoveTo(6, 6), gfx.LineTo(18, 18), gfx.MoveTo(18, 6), gfx.LineTo(6, 18)}}',
  check: 'gfx.Icon{ViewBox: 24, Stroke: 2, Cap: gfx.CapRound, Join: gfx.JoinRound, Commands: []gfx.PathCommand{gfx.MoveTo(5, 12), gfx.LineTo(10, 17), gfx.LineTo(19, 7)}}',
  arrowRight: 'gfx.Icon{ViewBox: 24, Stroke: 2, Cap: gfx.CapRound, Join: gfx.JoinRound, Commands: []gfx.PathCommand{gfx.MoveTo(4, 12), gfx.LineTo(20, 12), gfx.MoveTo(13, 5), gfx.LineTo(20, 12), gfx.LineTo(13, 19)}}',
  circle: 'gfx.Icon{ViewBox: 24, Stroke: 2, Cap: gfx.CapRound, Join: gfx.JoinRound, Commands: []gfx.PathCommand{gfx.MoveTo(12, 4), gfx.QuadTo(20, 4, 20, 12), gfx.QuadTo(20, 20, 12, 20), gfx.QuadTo(4, 20, 4, 12), gfx.QuadTo(4, 4, 12, 4)}}'
};

export interface EncodeValueOpts {
  goKind?: 'rune';
  goTypeStr?: string;
}

function goRuneLiteral(val: unknown): string {
  const s = String(val ?? '');
  const ch = [...s][0] ?? ' ';
  switch (ch) {
    case '\\': return `'\\\\'`;
    case "'": return `'\\''`;
    case '\n': return `'\\n'`;
    case '\r': return `'\\r'`;
    case '\t': return `'\\t'`;
    default: return `'${ch}'`;
  }
}

export function encodeValue(type: ValueType, val: unknown, opts?: EncodeValueOpts): string {
  switch (type.kind) {
    case 'string':
      return opts?.goKind === 'rune' ? goRuneLiteral(val) : goString(String(val ?? ''));
    case 'number':
      return goNumber(Number(val ?? 0));
    case 'bool':
      return val ? 'true' : 'false';
    case 'color':
      return goColor(String(val ?? '#000000'));
    case 'enum': {
      const found = type.options.find((o) => o.value === val);
      if (found?.goExpr) return found.goExpr;
      return goString(String(val ?? ''));
    }
    case 'stringList': {
      const list = Array.isArray(val) ? val : [];
      return `[]string{${list.map((x) => goString(String(x))).join(', ')}}`;
    }
    case 'objectList': {
      const list = Array.isArray(val) ? (val as Record<string, unknown>[]) : [];
      const sliceType = opts?.goTypeStr ?? '';
      const items = list.map((row) => {
        if (!row || typeof row !== 'object') return '{}';
        const parts: string[] = [];
        for (const f of type.itemFields) {
          const goField = f.goFieldName || f.key;
          if (f.key.startsWith('_')) continue;
          if (!/^[A-Z][A-Za-z0-9_]*$/.test(goField)) continue;
          const raw = row[f.key] !== undefined ? row[f.key] : f.default;
          parts.push(`${goField}: ${encodeValue(f.type, raw, { goKind: f.goKind, goTypeStr: f.goTypeStr })}`);
        }
        return `{${parts.join(', ')}}`;
      });
      return `${sliceType}{${items.join(', ')}}`;
    }
    case 'icon': {
      const s = String(val ?? '').trim();
      if (!s) return 'gfx.Icon{}';
      if (ICON_EXPRS[s]) return ICON_EXPRS[s];
      return s;
    }
    case 'nodeRef':
      return goString(String(val ?? ''));
    case 'goExpr': {
      const s = typeof val === 'string' ? val.trim() : '';
      return s || 'nil';
    }
    default:
      return goString(String(val ?? ''));
  }
}

export function dependsSatisfied(
  dep: PropertySpec['dependsOn'],
  props: Record<string, unknown>
): boolean {
  if (!dep) return true;
  const v = props[dep.key];
  if (dep.equals !== undefined) return v === dep.equals || JSON.stringify(v) === JSON.stringify(dep.equals);
  if (dep.truthy !== undefined) return Boolean(v) === dep.truthy;
  return Boolean(v);
}
