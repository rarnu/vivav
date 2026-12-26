export interface GoToken {
  type: 'ident' | 'string' | 'punct' | 'number';
  value: string;
  start: number;
  end: number;
}

export function tokenizeGo(src: string): GoToken[] {
  const tokens: GoToken[] = [];
  let i = 0;
  const n = src.length;
  const isIdentStart = (ch: string) => /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) >= 128;
  const isIdentPart = (ch: string) => /[A-Za-z0-9_]/.test(ch) || ch.charCodeAt(0) >= 128;

  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n - 1 && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    if (c === '`') {
      const start = i++;
      while (i < n && src[i] !== '`') i++;
      i = Math.min(n, i + 1);
      tokens.push({ type: 'string', value: src.slice(start, i), start, end: i });
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      const start = i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') i += 2; else i++;
      }
      i = Math.min(n, i + 1);
      tokens.push({ type: 'string', value: src.slice(start, i), start, end: i });
      continue;
    }
    if (isIdentStart(c)) {
      const start = i++;
      while (i < n && isIdentPart(src[i])) i++;
      tokens.push({ type: 'ident', value: src.slice(start, i), start, end: i });
      continue;
    }
    if (/[0-9]/.test(c)) {
      const start = i++;
      while (i < n && /[0-9a-zA-Z_.]/.test(src[i])) i++;
      tokens.push({ type: 'number', value: src.slice(start, i), start, end: i });
      continue;
    }
    tokens.push({ type: 'punct', value: c, start: i, end: i + 1 });
    i++;
  }
  return tokens;
}

export interface GoMethodInfo {
  name: string;
  receiverName: string;
  receiverType: string; // without '*'
  isPointerReceiver: boolean;
  start: number;
  bodyStart: number; // index just after '{'
  bodyEnd: number;   // index of matching '}'
  end: number;       // index after '}'
  paramsRaw: string;
  paramTypes: string[];
  paramRange: { start: number; end: number }; // inside '(' and ')'
}

function findMatching(tokens: GoToken[], openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let k = openIdx; k < tokens.length; k++) {
    if (tokens[k].value === openCh) depth++;
    else if (tokens[k].value === closeCh) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

function splitTopLevelComma(s: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
  for (const ch of s) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function extractParamTypes(paramsRaw: string): string[] {
  const raw = paramsRaw.trim();
  if (!raw) return [];
  const groups = splitTopLevelComma(raw);
  const result: string[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (!g) continue;
    const fields = g.split(/\s+/).filter(Boolean);
    if (fields.length >= 2) {
      // 'sender Sender' or 'x ...string' or 'm map[string]int' (rare single space inside type)
      const typeStr = fields.slice(1).join(' ');
      const nextGroupFirst = groups[gi + 1]?.split(/\s+/)[0];
      // Heuristic: if this group has multiple identifiers and next group looks like a type with no type after it, handle normal cases first
      if (fields[0] === '*' || fields[0] === '...') {
        result.push(g);
        continue;
      }
      result.push(typeStr);
      void nextGroupFirst;
    } else {
      // single identifier could be unnamed type 'string' OR name part of 'a, b int' handled via groups; check next group
      const next = groups[gi + 1];
      if (next && next.split(/\s+/).length >= 2) {
        // current is name without type (e.g. 'a' in 'a, b int') -> defer: merge handled by lookahead below
        // Simplify: mark pending name count
        result.push('__pending_name__');
      } else {
        result.push(g);
      }
    }
  }
  // Normalize pending names using following group's type
  const normalized: string[] = [];
  for (let i = 0; i < result.length; i++) {
    if (result[i] === '__pending_name__') {
      const nextVal = result[i + 1] ?? 'interface{}';
      normalized.push(nextVal);
    } else {
      normalized.push(result[i]);
    }
  }
  return normalized;
}

export function parseGoPackageName(src: string): string | null {
  const tokens = tokenizeGo(src);
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].value === 'package' && tokens[i + 1].type === 'ident') return tokens[i + 1].value;
  }
  return null;
}

export function findGoMethods(src: string): GoMethodInfo[] {
  const tokens = tokenizeGo(src);
  const methods: GoMethodInfo[] = [];
  let braceDepth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.value === '{') braceDepth++;
    else if (t.value === '}') braceDepth = Math.max(0, braceDepth - 1);

    if (t.value !== 'func' || braceDepth !== 0) continue;
    let j = i + 1;
    if (j >= tokens.length) continue;
    let receiverName = '', receiverType = '', isPointer = false;
    if (tokens[j].value === '(') {
      const closeParen = findMatching(tokens, j, '(', ')');
      if (closeParen < 0) continue;
      const rawRecv = src.slice(tokens[j].end, tokens[closeParen].start).trim();
      const fields = rawRecv.split(/\s+/).filter(Boolean);
      const typePart = fields.length >= 2 ? fields.slice(1).join(' ') : fields[0] || '';
      receiverName = fields.length >= 2 ? fields[0] : '';
      isPointer = typePart.startsWith('*');
      receiverType = typePart.replace(/^\*/, '').trim();
      j = closeParen + 1;
    }
    if (j >= tokens.length || tokens[j].type !== 'ident') continue;
    const name = tokens[j].value;
    j++;
    if (tokens[j]?.value !== '(') continue;
    const closeParams = findMatching(tokens, j, '(', ')');
    if (closeParams < 0) continue;
    const paramsRaw = src.slice(tokens[j].end, tokens[closeParams].start);
    const paramRange = { start: tokens[j].end, end: tokens[closeParams].start };
    // Find body '{'
    let b = closeParams + 1;
    while (b < tokens.length && tokens[b].value !== '{') b++;
    if (b >= tokens.length) continue;
    const closeBody = findMatching(tokens, b, '{', '}');
    if (closeBody < 0) continue;
    methods.push({
      name, receiverName, receiverType, isPointerReceiver: isPointer,
      start: t.start, bodyStart: tokens[b].end, bodyEnd: tokens[closeBody].start, end: tokens[closeBody].end,
      paramsRaw, paramTypes: extractParamTypes(paramsRaw), paramRange
    });
    i = closeBody;
    braceDepth = 0;
  }
  return methods;
}

export function findMethodOnStruct(src: string, structName: string, methodName: string): GoMethodInfo | undefined {
  return findGoMethods(src).find((m) => m.name === methodName && m.receiverType === structName);
}

export function listCompatibleMethods(files: { fileName: string; text: string }[], structName: string, paramTypeName: string): { method: GoMethodInfo; fileName: string }[] {
  const out: { method: GoMethodInfo; fileName: string }[] = [];
  for (const f of files) {
    for (const m of findGoMethods(f.text)) {
      if (m.receiverType !== structName) continue;
      if (paramTypeName && m.paramTypes.length === 1 && m.paramTypes[0] === paramTypeName) {
        out.push({ method: m, fileName: f.fileName });
      }
    }
  }
  out.sort((a, b) => a.method.name.localeCompare(b.method.name));
  return out;
}

export type EventStubPlan =
  | { kind: 'exists'; bodyStart: number; name: string }
  | { kind: 'mismatch'; method: GoMethodInfo; expectedParamType: string; suggestion: string }
  | { kind: 'append'; insertOffset: number; text: string; cursorOffsetInInserted: number };

export function planEventStub(src: string, structName: string, methodName: string, paramTypeName: string, bodyPrefix = '', customParams?: { sig: string; types: string[] }): EventStubPlan {
  const existing = findMethodOnStruct(src, structName, methodName);
  const expectedParams = customParams ? customParams.types : (paramTypeName ? [paramTypeName] : []);
  const paramPart = customParams ? customParams.sig : (paramTypeName ? `sender ${paramTypeName}` : '');
  if (existing) {
    const matches = existing.paramTypes.length === expectedParams.length && existing.paramTypes.every((t, idx) => t === expectedParams[idx]);
    if (matches) return { kind: 'exists', bodyStart: existing.bodyStart, name: methodName };
    const receiver = `${existing.receiverName || 'm'} *${structName}`;
    const suggestion = `func (${receiver}) ${methodName}(${paramPart}) {`;
    return { kind: 'mismatch', method: existing, expectedParamType: paramPart, suggestion };
  }
  const prefix = src.length === 0 || src.trim().length === 0 ? '' : (src.endsWith('\n') ? '\n' : '\n\n');
  let inner: string;
  if (bodyPrefix.trim()) {
    const indented = bodyPrefix.replace(/\r?\n/g, '\n\t');
    inner = `{\n\t${indented}\n\t\n}`;
  } else {
    inner = `{\n\t\n}`;
  }
  const text = `${prefix}func (m *${structName}) ${methodName}(${paramPart}) ${inner}\n`;
  const cursorOffsetInInserted = text.lastIndexOf('\n\t') + 2;
  return { kind: 'append', insertOffset: src.length, text, cursorOffsetInInserted };
}
