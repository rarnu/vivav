import { z } from 'zod';
import type { FormDocument, NodeLayout, NodeSpec, SlotInstance } from './types';
import { getControlSpec } from './registry/specs';
import { syncChoiceDrivenSlots } from './registry/factory';

const anchorsSchema = z.object({
  left: z.boolean(),
  top: z.boolean(),
  right: z.boolean(),
  bottom: z.boolean()
});

const absoluteLayoutSchema = z.object({
  mode: z.literal('absolute'),
  left: z.number(),
  top: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  rightOffset: z.number(),
  bottomOffset: z.number(),
  anchors: anchorsSchema
});

const flowLayoutSchema = z.object({
  mode: z.literal('flow'),
  width: z.union([z.number().positive(), z.enum(['auto', 'fill'])]).optional(),
  height: z.union([z.number().positive(), z.enum(['auto', 'fill'])]).optional(),
  grow: z.number().optional(),
  shrink: z.number().optional(),
  alignSelf: z.string().optional(),
  margin: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  colSpan: z.number().int().positive().optional(),
  rowSpan: z.number().int().positive().optional()
});

export const nodeLayoutSchema = z.discriminatedUnion('mode', [absoluteLayoutSchema, flowLayoutSchema]);

const slotLayoutSchema = z.object({
  mode: z.enum(['flow', 'absolute']),
  direction: z.enum(['column', 'row']).optional(),
  width: z.union([z.number().positive(), z.enum(['fill', 'auto'])]).optional(),
  height: z.union([z.number().positive(), z.enum(['fill', 'auto'])]).optional(),
  grow: z.number().optional(),
  pad: z.number().optional(),
  gap: z.number().optional(),
  justify: z.string().optional(),
  items: z.string().optional(),
  scrollable: z.boolean().optional()
});

export const nodeSpecSchema: z.ZodType<NodeSpec> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    catalogId: z.string().optional(),
    name: z.string().min(1),
    props: z.record(z.unknown()),
    layout: nodeLayoutSchema,
    events: z.record(z.string()),
    slots: z.array(slotInstanceSchema).optional()
  })
);

export const slotInstanceSchema: z.ZodType<SlotInstance> = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  layout: slotLayoutSchema,
  children: z.array(nodeSpecSchema)
});

export const formDocumentSchema: z.ZodType<FormDocument> = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('form'),
  go: z.object({
    package: z.string().min(1).regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    fileBase: z.string().min(1),
    structName: z.string().min(1).regex(/^[A-Z][A-Za-z0-9_]*$/),
    businessModel: z.string()
  }),
  window: z.object({
    title: z.string(),
    width: z.number().positive(),
    height: z.number().positive(),
    minWidth: z.number(),
    minHeight: z.number(),
    theme: z.enum(['system', 'light', 'dark']),
    background: z.string().nullable()
  }),
  layoutMode: z.enum(['absolute', 'flow']),
  root: nodeSpecSchema,
  nonVisual: z.array(nodeSpecSchema),
  design: z.object({
    gridSize: z.number().positive(),
    showGrid: z.boolean(),
    snapToGrid: z.boolean(),
    showGuides: z.boolean(),
    lockedIds: z.array(z.string()),
    activeTabSlotByNode: z.record(z.string())
  })
});

export function parseFormDocumentJson(text: string): { doc?: FormDocument; errors: string[] } {
  try {
    const raw: unknown = JSON.parse(text);
    const res = formDocumentSchema.safeParse(raw);
    if (!res.success) {
      return {
        errors: res.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      };
    }
    const semantic = validateSemanticConstraints(res.data);
    if (semantic.length > 0) return { errors: semantic };
    normalizeDynamicSlotsInDoc(res.data);
    return { doc: res.data, errors: [] };
  } catch (err) {
    return { errors: [`JSON 语法错误: ${(err as Error).message}`] };
  }
}

export function validateSemanticConstraints(doc: FormDocument): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  const visit = (n: NodeSpec) => {
    if (ids.has(n.id)) errors.push(`重复的节点 id: ${n.id}`);
    ids.add(n.id);
    if (names.has(n.name)) errors.push(`控件 name 重复: ${n.name}`);
    names.add(n.name);
    for (const s of n.slots ?? []) {
      s.children.forEach(visit);
    }
  };
  visit(doc.root);
  doc.nonVisual.forEach(visit);
  return errors;
}

export function serializeFormDocument(doc: FormDocument): string {
  return JSON.stringify(canonicalize(doc), null, 2) + '\n';
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

function normalizeDynamicSlotsInDoc(doc: FormDocument): void {
  const visit = (n: NodeSpec) => {
    const spec = getControlSpec(n.type);
    if (spec?.choiceDrivenSlots) syncChoiceDrivenSlots(n, spec);
    for (const s of n.slots ?? []) s.children.forEach(visit);
  };
  visit(doc.root);
  doc.nonVisual.forEach(visit);
}
