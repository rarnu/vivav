import metaJson from './generated/viva-meta.json';
import type { ImportSpec, NodeBuildContext, PropertySpec, SlotSpec, ValueType } from './types';
import type { ControlSpec, EventSpec } from './types';
import type { NodeSpec } from '../types';
import { goNumber, goString, pascalCase } from '../utils';
import { dependsSatisfied, encodeValue } from './goValue';
import {
  bindFieldName, openFieldName, resolveHandleFieldName, resolveStateFieldName
} from './specs';
import { p } from './commonProps';

export interface EnumOptMeta { value: string; label: string; goExpr: string }
export interface DependsMeta { key: string; truthy?: boolean; equals?: unknown }
export interface ValueTypeMeta {
  kind: string;
  multiline?: boolean;
  options?: EnumOptMeta[];
  itemFields?: PropMeta[];
}
export interface PropMeta {
  key: string;
  label: string;
  category: string;
  description?: string;
  type: ValueTypeMeta;
  default: unknown;
  goKind?: string;
  source: string;
  paramIndex?: number;
  fieldName?: string;
  methodName?: string;
  methodPairIndex?: number;
  noArgMethod?: boolean;
  goTypeStr?: string;
  optionCall?: string;
  slotId?: string;
  dependsOn?: DependsMeta;
  alwaysEmit?: boolean;
  hidden?: boolean;
}
export interface SlotMeta { id: string; label: string; defaultMode: string; direction: string }
export interface EventMeta {
  id: string;
  label: string;
  defaultSuffix: string;
  kind: string;
  expr: string;
  unpack?: boolean;
  unpackNames?: string[];
  okName?: string;
  indexExpr?: string;
  textExpr?: string;
  valueExpr?: string;
  description?: string;
  handlerSig?: string;
  handlerTypes?: string[];
  callbackTpl?: string;
}
export interface ArgPlan {
  paramIndex?: number;
  kind: string;
  propKey?: string;
  propKey2?: string;
  slotId?: string;
  specTypeGo?: string;
  specPtr?: boolean;
  fieldNameProp?: string;
  anchorField?: string;
  expr?: string;
}
export interface ExtraFieldMeta {
  propKey: string;
  defaultName?: string;
  goType: string;
  initKind: string;
  valueProp?: string;
}
export interface StateFieldMeta {
  fieldNameProp: string;
  goType: string;
  initMode: string;
}
export interface ImportMeta { path: string; name: string }
export interface EntryMeta {
  catalogId: string;
  title: string;
  titleZh: string;
  category: string;
  summaryZh: string;
  kind: string; // handleView | funcBox | recipe
  placement: string;
  funcPkgPath?: string;
  funcPkgName?: string;
  funcName?: string;
  handleTypeGo?: string;
  handleCtor?: string;
  handleCtorNeedsField?: boolean;
  resultBoxField?: string;
  resultVar?: string;
  returnKind: string;
  specTypeGo?: string;
  imports: ImportMeta[];
  args?: ArgPlan[];
  props: PropMeta[];
  stateFields?: StateFieldMeta[];
  slots?: SlotMeta[];
  extraFields?: ExtraFieldMeta[];
  events: EventMeta[];
  defaultEvent?: string;
  reason?: string;
}
export interface MetaFile { vivaCommit: string; entries: EntryMeta[] }

export const DEFAULT_META_FILE = metaJson as unknown as MetaFile;

const PARAM_LABEL_MAP: Record<string, string> = {
  label: '标签/文字', placeholder: '占位提示', title: '标题', description: '描述', text: '文本',
  value: '值', min: '最小值', max: '最大值', step: '步长', separator: '分隔符', count: '数量'
};

function zhLabelFor(pm: PropMeta): string {
  if (pm.key === 'handleField') return '控件句柄字段名 (*Handle)';
  if (pm.key === 'anchorNode') return '锚点/目标控件';
  if (pm.label && pm.label !== pm.key && pm.label !== pm.fieldName && pm.label !== pm.methodName) {
    return pm.label;
  }
  return PARAM_LABEL_MAP[pm.key.toLowerCase()] || pm.label || pm.key;
}

function convertValueType(vt: ValueTypeMeta): ValueType {
  switch (vt.kind) {
    case 'string': return vt.multiline ? { kind: 'string', multiline: true } : { kind: 'string' };
    case 'number': return { kind: 'number' };
    case 'bool': return { kind: 'bool' };
    case 'color': return { kind: 'color' };
    case 'enum': return { kind: 'enum', options: (vt.options ?? []).map((o) => ({ value: o.value, label: o.label, goExpr: o.goExpr })) };
    case 'stringList': return { kind: 'stringList' };
    case 'icon': return { kind: 'icon' };
    case 'nodeRef': return { kind: 'nodeRef' };
    case 'goExpr': return { kind: 'goExpr' };
    case 'objectList':
      return {
        kind: 'objectList',
        itemFields: (vt.itemFields ?? []).filter((f) => !f.hidden).map((f) => ({
          key: f.key,
          goFieldName: f.fieldName || f.key,
          label: zhLabelFor(f),
          category: '项字段',
          type: convertValueType(f.type),
          default: f.default,
          goKind: f.goKind === 'rune' ? 'rune' : undefined,
          goTypeStr: f.goTypeStr,
          dependsOn: f.dependsOn ? { key: f.dependsOn.key, truthy: f.dependsOn.truthy, equals: f.dependsOn.equals } : undefined
        }))
      };
    default:
      return { kind: 'string' };
  }
}

function convertPropertySpec(pm: PropMeta): PropertySpec {
  return {
    key: pm.key,
    label: zhLabelFor(pm),
    category: pm.category || '参数设置',
    description: pm.description || undefined,
    type: convertValueType(pm.type),
    default: pm.default,
    goKind: pm.goKind === 'rune' ? 'rune' : undefined,
    goTypeStr: pm.goTypeStr,
    dependsOn: pm.dependsOn
      ? { key: pm.dependsOn.key, truthy: pm.dependsOn.truthy, equals: pm.dependsOn.equals }
      : undefined,
    target: pm.source === 'stateField' || pm.source === 'binding' ? 'state' : 'ctor',
    fieldName: pm.source === 'binding' && pm.type.kind === 'string' && (pm.key === 'fieldVarName' || pm.key.endsWith('Field')) ? true : undefined
  };
}

export function fieldVarForProp(node: NodeSpec, propKey: string | undefined, defaultSuffix = ''): string {
  const pk = propKey || '';
  if (pk === 'handleField') return resolveHandleFieldName(node);
  if (pk === 'stateField') {
    const v = node.props.stateField;
    return typeof v === 'string' && v.trim() ? v.trim() : `${node.name}State`;
  }
  if (pk === 'bindField') {
    const v = node.props.bindField;
    return typeof v === 'string' && v.trim() ? v.trim() : `${node.name}Value`;
  }
  if (pk === 'openField') return openFieldName(node);
  const v = pk ? node.props[pk] : undefined;
  if (typeof v === 'string' && v.trim()) return v.trim();
  const derivedSuffix = pk.endsWith('Field') ? pk.slice(0, -5).slice(0, 1).toUpperCase() + pk.slice(1, -5) : (pk || defaultSuffix || 'Field');
  const suffix = defaultSuffix || derivedSuffix;
  return `${node.name}${suffix}`;
}

function withTokens(s: string | undefined, node: NodeSpec): string | undefined {
  if (!s) return s;
  return s
    .replace(/\{handleField\}/g, resolveHandleFieldName(node))
    .replace(/\{stateField\}/g, fieldVarForProp(node, 'stateField'))
    .replace(/\{bindField\}/g, bindFieldName(node))
    .replace(/\{openField\}/g, openFieldName(node));
}

function slotDefaultLayout(sm: SlotMeta): SlotSpec['defaultLayout'] {
  return {
    mode: (sm.defaultMode === 'absolute' ? 'absolute' : 'flow'),
    direction: sm.direction === 'row' ? 'row' : 'column',
    gap: 8
  };
}

function buildChainCode(propsMeta: PropMeta[], propSpecsByKey: Map<string, PropertySpec>, props: Record<string, unknown>, source: string, paramIndex?: number): string {
  const list = propsMeta.filter((p) => p.source === source && (paramIndex === undefined || (p.paramIndex ?? 0) === paramIndex));
  let out = '';
  for (let i = 0; i < list.length; i++) {
    const pm = list[i];
    if (!pm.methodName) continue;
    if (pm.methodPairIndex === 2) continue; // handled by pairIndex 1
    const ps = propSpecsByKey.get(pm.key);
    const val = props[pm.key] !== undefined ? props[pm.key] : ps?.default;
    if (pm.methodPairIndex === 1) {
      const partner = list.find((x) => x.methodName === pm.methodName && x.methodPairIndex === 2);
      const val2 = partner ? (props[partner.key] !== undefined ? props[partner.key] : partner.default) : 0;
      const def2 = partner?.default;
      if (JSON.stringify(val) !== JSON.stringify(ps?.default) || JSON.stringify(val2) !== JSON.stringify(def2)) {
        out += `.${pm.methodName}(${goNumber(Number(val ?? 0))}, ${goNumber(Number(val2 ?? 0))})`;
      }
      continue;
    }
    if (pm.noArgMethod) {
      if (val) out += `.${pm.methodName}()`;
      continue;
    }
    if (!pm.alwaysEmit && JSON.stringify(val) === JSON.stringify(ps?.default)) continue;
    const goVal = ps ? encodeValue(ps.type, val, { goKind: ps.goKind, goTypeStr: ps.goTypeStr }) : goNumber(Number(val ?? 0));
    out += `.${pm.methodName}(${goVal})`;
  }
  return out;
}

function buildSpecLiteral(pmArg: ArgPlan, entry: EntryMeta, spec: ControlSpec, props: Record<string, unknown>, ctx: NodeBuildContext): string {
  const parts: string[] = [];
  const specPropMap = new Map(spec.props.map((sp) => [sp.key, sp]));
  for (const pm of entry.props) {
    if ((pm.paramIndex ?? 0) !== (pmArg.paramIndex ?? 0)) continue;
    if (pm.source === 'specField') {
      const ps = specPropMap.get(pm.key);
      if (!ps) continue;
      if (!dependsSatisfied(ps.dependsOn, props)) continue;
      const val = props[pm.key] !== undefined ? props[pm.key] : pm.default;
      if (pm.type.kind === 'icon' && (!val || String(val).trim() === '')) continue;
      parts.push(`${pm.fieldName}: ${ctx.goProp(pm.key)}`);
    } else if (pm.source === 'specSlot' && pm.slotId && pm.fieldName) {
      parts.push(`${pm.fieldName}: ${ctx.closureForSlot(pm.slotId)}`);
    }
  }
  return `${pmArg.specPtr ? '&' : ''}${pmArg.specTypeGo}{${parts.join(', ')}}`;
}

function buildMenuClosure(entry: EntryMeta, ctx: NodeBuildContext, node: NodeSpec): string {
  const raw = ctx.prop('MenuItems');
  const items = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const evMeta = entry.events.find((e) => e.kind === 'menuItem');
  const evSpec = evMeta ? entry.events.length : 0;
  void evSpec;
  const lines: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    if (it.separator === true) {
      lines.push('items.Separator()');
      continue;
    }
    let chain = '';
    if (it.disabled === true) chain += '.Disabled(true)';
    if (it.checked === true) chain += '.Checked(true)';
    if (it.destructive === true) chain += '.Destructive()';
    if (it.description && String(it.description).trim()) chain += `.Description(${goString(String(it.description))})`;
    const label = String(it.label ?? `菜单项 ${i + 1}`);
    lines.push(`mi${i} := items.Item(${goString(label)})${chain}`);
    if (evMeta) {
      const method = node.events[evMeta.id];
      if (typeof method === 'string' && method.trim()) {
        const senderArg = `Sender{Name: ${goString(node.name)}, Label: ${goString(label)}, Index: ${i}}`;
        lines.push(`if mi${i}.Clicked() {\nm.${method}(${senderArg})\n}`);
      }
    }
  }
  return `func(items *ui.MenuItems) {\n${lines.join('\n')}\n}`;
}

function buildArgsForEntry(entry: EntryMeta, spec: ControlSpec, ctx: NodeBuildContext): string[] {
  const props = propsRecord(ctx, spec);
  const out: string[] = [];
  for (const a of entry.args ?? []) {
    switch (a.kind) {
      case 'prop':
        out.push(ctx.goProp(a.propKey!));
        break;
      case 'stateRef':
        out.push(`&m.${fieldVarForProp(ctx.node, 'stateField')}`);
        break;
      case 'openRef':
        out.push(ctx.openExpr ?? `&m.${openFieldName(ctx.node)}`);
        break;
      case 'fieldHandle':
        out.push(`m.${fieldVarForProp(ctx.node, a.fieldNameProp || 'fieldVarName', 'Input')}`);
        break;
      case 'aspectBox':
        out.push(`m.${fieldVarForProp(ctx.node, a.fieldNameProp || 'aspectField', 'RatioBox')}`);
        break;
      case 'anchorBox':
        out.push(ctx.anchorExpr ? ctx.anchorExpr() : 'ui.Box{}');
        break;
      case 'ptrFloat':
      case 'ptrInt':
        out.push(`&m.${fieldVarForProp(ctx.node, a.fieldNameProp || 'bindField')}`);
        break;
      case 'ptrTime':
        out.push(`&m.${fieldVarForProp(ctx.node, a.fieldNameProp || 'dateField', 'Date')}`);
        break;
      case 'ptrTimepicker':
        out.push(`&m.${fieldVarForProp(ctx.node, a.fieldNameProp || 'timeField', 'Time')}`);
        break;
      case 'sliceBind':
        out.push(`m.${fieldVarForProp(ctx.node, a.fieldNameProp || a.propKey || 'tagsField', 'Tags')}`);
        break;
      case 'spec':
        out.push(buildSpecLiteral(a, entry, spec, props, ctx));
        break;
      case 'slotClosure':
        out.push(ctx.closureForSlot(a.slotId || 'body'));
        break;
      case 'menuClosure':
        out.push(buildMenuClosure(entry, ctx, ctx.node));
        break;
      case 'constExpr':
        if (a.expr) out.push(a.expr);
        break;
      case 'valueChain': {
        const chain = buildChainCode(entry.props, new Map(spec.props.map((sp) => [sp.key, sp])), props, 'valueChain', a.paramIndex ?? 0);
        const raw = `${a.expr ?? ''}${chain}`;
        out.push(a.specPtr ? `*(${raw})` : raw);
        break;
      }
      case 'options': {
        for (const pm of entry.props.filter((p) => p.source === 'option')) {
          const ps = spec.props.find((x) => x.key === pm.key);
          const val = props[pm.key] !== undefined ? props[pm.key] : pm.default;
          if (!pm.optionCall) continue;
          if (!pm.optionCall.includes('{value}')) {
            if (val) out.push(pm.optionCall);
          } else {
            const goVal = ps ? encodeValue(ps.type, val, { goKind: ps.goKind }) : String(val ?? '');
            if (String(val ?? '') !== String(pm.default ?? '')) out.push(pm.optionCall.replace('{value}', goVal));
          }
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

function propsRecord(ctx: NodeBuildContext, spec: ControlSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pr of spec.props) out[pr.key] = ctx.prop(pr.key) !== undefined ? ctx.prop(pr.key) : pr.default;
  return out;
}

function buildEntryCall(entry: EntryMeta, spec: ControlSpec, ctx: NodeBuildContext): string {
  const args = buildArgsForEntry(entry, spec, ctx);
  const pkgQual = entry.imports.find((i) => i.path === entry.funcPkgPath)?.name || entry.funcPkgName || '';
  if (entry.kind === 'handleView') {
    const hv = resolveHandleFieldName(ctx.node);
    return `m.${hv}.${entry.funcName}(${args.join(', ')})`;
  }
  return `${pkgQual}.${entry.funcName}(${args.join(', ')})`;
}

function extraFieldVar(node: NodeSpec, propKey: string, defaultSuffix: string): string {
  return fieldVarForProp(node, propKey, defaultSuffix);
}

function extraFieldInit(ef: ExtraFieldMeta, n: NodeSpec): string | undefined {
  const v = extraFieldVar(n, ef.propKey, ef.defaultName || '');
  switch (ef.initKind) {
    case 'fieldHandle':
      return `m.${v} = &ui.Field{}`;
    case 'openBool':
      return n.props.initialOpen ? `m.${v} = true` : undefined;
    case 'floatBind':
    case 'intBind': {
      const numVal = Number(n.props[ef.valueProp || 'initialValue'] ?? 0);
      return `m.${v} = ${goNumber(Number.isFinite(numVal) ? numVal : 0)}`;
    }
    case 'sliceString': {
      const arr = Array.isArray(n.props[ef.valueProp || 'tags']) ? (n.props[ef.valueProp || 'tags'] as unknown[]) : [];
      return `m.${v} = []string{${arr.map((x) => goString(String(x))).join(', ')}}`;
    }
    case 'timeNow':
      return `m.${v} = time.Now()`;
    case 'timepickerDefault': {
      const pkgQual = ef.goType.includes('.') ? ef.goType.split('.')[0] : 'timepicker';
      return `m.${v} = ${pkgQual}.Value{Hour: 9, Minute: 30, Valid: true}`;
    }
    case 'aspectBox': {
      const w = Number(n.props.ratioW ?? 16), h = Number(n.props.ratioH ?? 9);
      const pkgQual = ef.goType.replace(/^\*/, '').split('.')[0] || 'aspectratio';
      return `m.${v} = ${pkgQual}.New().Ratio(${goNumber(w)}, ${goNumber(h)})`;
    }
    default:
      return undefined;
  }
}

export function buildMetaControlSpec(entry: EntryMeta): ControlSpec {
  const id = `viva.meta.${entry.catalogId}`;
  const cleanTitle = (entry.title || entry.catalogId).replace(/[^A-Za-z0-9]+/g, ' ').trim();
  const defaultBaseName = pascalCase(cleanTitle.replace(/\s+/g, '')) || 'Control';
  const funcGroupMap: Record<string, string> = {
    Basic: 'primitives', Forms: 'forms', 'Data Display': 'data', Feedback: 'feedback',
    Layout: 'layout', Navigation: 'navigation', Overlays: 'overlays'
  };
  const isHandleView = entry.kind === 'handleView';
  const hasAnchorStateArg = (entry.args ?? []).some((a) => Boolean(a.anchorField));
  const needsCustomBlock = entry.returnKind === 'resultBox' || entry.returnKind === 'boolCall' || entry.returnKind === 'voidCall'
    || hasAnchorStateArg || (entry.args ?? []).some((a) => a.kind === 'menuClosure');
  const placement: ControlSpec['placement'] = entry.placement === 'formOverlay' ? 'formOverlay' : 'child';
  const slotSpecs: SlotSpec[] = (entry.slots ?? []).map((sm) => ({
    id: sm.id, label: sm.label, defaultLayout: slotDefaultLayout(sm)
  }));

  const propSpecs = entry.props.filter((pm) => !pm.hidden).map(convertPropertySpec);
  if (placement !== 'formOverlay') propSpecs.push(p.visible());
  const propSpecMap = new Map(propSpecs.map((sp) => [sp.key, sp]));

  const imports: ImportSpec[] = [];
  for (const im of entry.imports) {
    if (im.path === 'github.com/vivaui/viva/ui') {
      if (!imports.some((x) => x.path === im.path)) imports.push({ path: im.path });
      continue;
    }
    const baseName = im.path.split('/').pop() || im.name;
    imports.push({ path: im.path, alias: im.name && im.name !== baseName ? im.name : undefined });
  }
  if (entry.extraFields?.some((ef) => ef.initKind === 'timeNow') && !imports.some((i) => i.path === 'time')) {
    imports.push({ path: 'time' });
  }
  // aspectratio.New used by aspectBox init
  if (entry.extraFields?.some((ef) => ef.initKind === 'aspectBox')) {
    const aspImp = entry.imports.find((i) => i.path.includes('/aspectratio'));
    if (aspImp && !imports.some((i) => i.path === aspImp.path)) imports.push({ path: aspImp.path });
  }

  const stateFields: NonNullable<ControlSpec['stateFields']> = [];
  if (isHandleView && entry.handleTypeGo) {
    stateFields.push({
      nameExpr: (n) => resolveHandleFieldName(n),
      type: entry.handleTypeGo,
      initAfterOthers: true,
      initExpr: (n) => {
        const hv = resolveHandleFieldName(n);
        let ctor = entry.handleCtor || '';
        if (entry.handleCtorNeedsField) {
          const fv = fieldVarForProp(n, 'fieldVarName', 'Input');
          ctor = ctor.replace(/\{field\}/g, `m.${fv}`);
        }
        ctor = ctor.replace(/\{multiState\}/g, `&m.${fieldVarForProp(n, "multiStateField", "MultiState")}`);
        const chain = buildChainCode(entry.props, propSpecMap, n.props, 'handleChain');
        return `m.${hv} = ${ctor}${chain}`;
      }
    });
  }
  for (const sf of entry.stateFields ?? []) {
    if (sf.initMode === 'structFields' || sf.initMode === 'zeroValue') {
      stateFields.push({
        nameExpr: (n) => fieldVarForProp(n, sf.fieldNameProp || 'stateField'),
        type: sf.goType,
        initExpr: (n) => {
          const sv = fieldVarForProp(n, sf.fieldNameProp || 'stateField');
          if (sf.initMode === 'zeroValue') return undefined;
          const lines: string[] = [];
          for (const pm of entry.props.filter((p) => p.source === 'stateField')) {
            const ps = propSpecMap.get(pm.key);
            const val = n.props[pm.key] !== undefined ? n.props[pm.key] : pm.default;
            if (JSON.stringify(val) === JSON.stringify(pm.default)) continue;
            const goVal = ps ? encodeValue(ps.type, val, { goKind: ps.goKind }) : String(val ?? '');
            lines.push(`m.${sv}.${pm.fieldName} = ${goVal}`);
          }
          return lines.length ? lines.join('\n') : undefined;
        }
      });
    }
  }
  const extraFieldsList: ExtraFieldMeta[] = [...(entry.extraFields ?? [])];
  if (entry.handleCtorNeedsField && !extraFieldsList.some((ef) => ef.propKey === 'fieldVarName')) {
    extraFieldsList.push({ propKey: 'fieldVarName', defaultName: 'Input', goType: '*ui.Field', initKind: 'fieldHandle' });
    if (!propSpecs.some((sp) => sp.key === 'fieldVarName')) {
      propSpecs.push({ key: 'fieldVarName', label: '输入绑定变量名 (*ui.Field)', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' });
    }
  }
  for (const ef of extraFieldsList) {
    if (ef.propKey === 'bindField' || ef.propKey === 'openField') {
      // Skip duplicates if a StateFieldMeta already uses same name/type
      stateFields.push({
        nameExpr: (n) => fieldVarForProp(n, ef.propKey, ef.defaultName || ''),
        type: ef.goType,
        initExpr: (n) => extraFieldInit(ef, n)
      });
    } else {
      stateFields.push({
        nameExpr: (n) => fieldVarForProp(n, ef.propKey, ef.defaultName || ''),
        type: ef.goType,
        initExpr: (n) => extraFieldInit(ef, n)
      });
    }
  }
  // Dedupe stateFields by model field name & type (keep first init or merge non-empty)
  const seenFieldNames = new Set<string>();
  const dedupStateFields = stateFields.filter((sf) => {
    const probeName = sf.nameExpr({ name: '__probe', props: {} } as NodeSpec);
    const k = `${probeName}:${sf.type}`;
    if (seenFieldNames.has(k)) return false;
    seenFieldNames.add(k);
    return true;
  });

  const events: EventSpec[] = entry.events.map((ev) => {
    const base: EventSpec = {
      id: ev.id,
      label: ev.label,
      defaultSuffix: ev.defaultSuffix,
      description: ev.description || ev.label,
      trigger: { kind: 'boxChain', expr: '' },
      indexExpr: ev.indexExpr,
      textExpr: ev.textExpr,
      valueExpr: ev.valueExpr,
      unpack: ev.unpack && ev.unpackNames ? { names: ev.unpackNames, okName: ev.okName } : undefined
    };
    if (ev.kind === 'handleMethod') {
      base.trigger = { kind: 'stateMethod', expr: ev.expr };
    } else if (ev.kind === 'resultBool') {
      base.trigger = { kind: 'boxChain', expr: ev.expr }; // {res} token resolved by generate.ts
    } else if (ev.kind === 'menuItem') {
      base.trigger = { kind: 'boxChain', expr: 'false' };
      base.customOnly = true;
    } else {
      base.trigger = { kind: 'boxChain', expr: ev.expr || 'b.Clicked()' };
    }
    return base;
  });

  const defaultEvent = entry.defaultEvent || (events[0]?.id ?? undefined);

  const specObj: ControlSpec = {
    id,
    catalogIds: [entry.catalogId],
    title: entry.title || entry.catalogId,
    titleZh: entry.title || entry.catalogId,
    defaultBaseName,
    adapterKind: 'node',
    ctor: '',
    functionalGroup: funcGroupMap[entry.category] || 'data',
    icon: 'box',
    defaultSize: defaultSizeFor(entry),
    placement,
    isContainer: slotSpecs.length > 0,
    slots: slotSpecs.length ? slotSpecs : undefined,
    previewFidelity: 'full',
    metaHandle: isHandleView,
    resultBoxVar: entry.resultVar || 'res',
    imports,
    stateFields: dedupStateFields,
    props: propSpecs,
    events,
    defaultEvent,
    helpText: entry.summaryZh || undefined
  };
  if (!needsCustomBlock) {
    specObj.customBoxChain = (ctx, tail) => `${buildEntryCall(entry, specObj, ctx)}${tail}`;
  } else {
    specObj.customBlockBoxVar = entry.returnKind === 'resultBox' || hasAnchorStateArg;
    specObj.customBlock = (ctx, tail) => {
      if (hasAnchorStateArg) {
        const sa = (entry.args ?? []).find((a) => a.anchorField)!;
        const sv = fieldVarForProp(ctx.node, 'stateField');
        const anchorLine = `m.${sv}.${sa.anchorField} = ${ctx.anchorExpr ? ctx.anchorExpr() : 'ui.Box{}'}`;
        const bLine = `b := ${buildEntryCall(entry, specObj, ctx)}${tail}`;
        return [anchorLine, bLine, ctx.eventBlock('b')].filter(Boolean).join('\n');
      }
      const call = buildEntryCall(entry, specObj, ctx);
      if (entry.returnKind === 'resultBox') {
        const boxField = entry.resultBoxField || 'Box';
        const lines = [`res := ${call}`, `b := res.${boxField}${tail}`, ctx.eventBlock('b')].filter(Boolean);
        return lines.join('\n');
      }
      return call;
    };
  }
  return specObj;
}

function defaultSizeFor(entry: EntryMeta): { width: number; height: number } {
  if (entry.placement === 'formOverlay') return { width: 360, height: 220 };
  if ((entry.slots ?? []).length > 0) return { width: 320, height: 180 };
  if (entry.category === 'Data Display') return { width: 300, height: 120 };
  if (entry.category === 'Forms') return { width: 240, height: 36 };
  return { width: 200, height: 32 };
}

export function registerMetaSpecs(map: Map<string, ControlSpec>, metaFile: MetaFile = DEFAULT_META_FILE): Map<string, ControlSpec> {
  for (const k of [...map.keys()]) {
    if (k.startsWith('viva.meta.')) map.delete(k);
  }
  const byCatalog = new Map<string, ControlSpec>();
  for (const entry of metaFile.entries) {
    if (entry.kind === 'recipe') continue;
    const spec = buildMetaControlSpec(entry);
    map.set(spec.id, spec);
    byCatalog.set(entry.catalogId, spec);
  }
  return byCatalog;
}

