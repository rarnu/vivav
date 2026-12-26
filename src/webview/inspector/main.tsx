import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HostToInspectorMessage, InspectorStatePayload, InspectorToHostMessage, PropertyViewSpec, SelectedNodePayload } from '../../shared/protocol';
import type { WindowSpec } from '../../core/types';
import type { PropertySpec } from '../../core/registry/types';
import { dependsSatisfied } from '../../core/registry/goValue';
import { vs } from '../shared/vscodeApi';
import '../shared/common.css';
import './style.css';

type Tab = 'props' | 'events';

const CAT_ORDER = ['设计', '位置与尺寸', '文本', '内容', '集合与数据', '外观', '布局', '数据绑定', '参数设置', '行为', '选项参数 (Option)', '高级'];

function post(m: InspectorToHostMessage): void {
  vs().postMessage(m);
}

function App(): React.JSX.Element {
  const [state, setState] = useState<InspectorStatePayload | null>(null);
  const [tab, setTab] = useState<Tab>('props');
  const [search, setSearch] = useState('');
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const h = (ev: MessageEvent) => {
      const m = ev.data as HostToInspectorMessage & { type: string };
      if (m.type === 'inspectorState') setState(m.state);
      else if (m.type === 'toast') {
        setToast((m as { message?: string }).message || '');
        setTimeout(() => setToast(null), 3500);
      }
    };
    window.addEventListener('message', h);
    post({ type: 'ready' });
    return () => window.removeEventListener('message', h);
  }, []);

  if (!state) return <div className="empty-state">正在初始化属性面板…</div>;

  const first = state.nodes[0];
  const ids = state.nodes.map((n) => n.id);

  return (
    <div className="inspector-root">
      <div className="inspector-top">
        {first ? (
          <select className="node-selector" value={first.id} onChange={(e) => post({ type: 'focusDesignerNode', nodeId: e.target.value })}>
            {state.nodeOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        ) : (
          <div className="node-selector form-title">窗体 (Form)</div>
        )}
        <div className="tabs">
          <button className={tab === 'props' ? 'tab active' : 'tab'} onClick={() => setTab('props')}>属性 Properties</button>
          <button className={tab === 'events' ? 'tab active' : 'tab'} onClick={() => setTab('events')} disabled={!first}>
            事件 Events{first ? ` (${first.events.length})` : ''}
          </button>
        </div>
        <div className="filter-row">
          <input placeholder={tab === 'props' ? '筛选属性…' : '筛选事件…'} value={search} onChange={(e) => setSearch(e.target.value)} />
          {search && <button className="clear-btn" onClick={() => setSearch('')}>×</button>}
        </div>
        {state.nodes.length > 1 && (
          <div className="multi-banner">已选中 {state.nodes.length} 个控件，公共属性将批量应用到全部选中项</div>
        )}
      </div>

      {toast && <div className="toast">{toast}</div>}

      <div className="inspector-body">
        {tab === 'props' ? (
          <PropsTab
            state={state}
            search={search.toLowerCase()}
            collapsed={collapsedCats}
            onToggleCat={(c) => setCollapsedCats((prev) => ({ ...prev, [c]: !prev[c] }))}
          />
        ) : first ? (
          <EventsTab nodes={state.nodes} compatible={state.compatibleMethods} search={search.toLowerCase()} />
        ) : (
          <div className="empty-state">请先在画布上选择一个控件以查看事件</div>
        )}
      </div>
    </div>
  );
}

function PropsTab({ state, search, collapsed, onToggleCat }: {
  state: InspectorStatePayload; search: string; collapsed: Record<string, boolean>; onToggleCat: (cat: string) => void;
}): React.JSX.Element {
  const nodes = state.nodes;
  if (nodes.length === 0) {
    return <WindowEditor win={state.formWindow} search={search} />;
  }
  const first = nodes[0];
  const ids = nodes.map((n) => n.id);

  // Collect common property keys across all selected nodes
  const commonKeys = useMemo(() => {
    const sets = nodes.map((n) => new Set(n.properties.map((p) => p.key)));
    return first.properties.filter((p) => sets.every((s) => s.has(p.key)) && p.key !== 'borderColor');
  }, [nodes, first]);

  const visibleProps = commonKeys.filter((p) => {
    if (!dependsSatisfied(p.dependsOn, first.values)) return false;
    if (!search) return true;
    return p.label.toLowerCase().includes(search) || p.key.toLowerCase().includes(search);
  });

  const cats = Array.from(new Set(visibleProps.map((p) => p.category))).sort((a, b) => {
    const ia = CAT_ORDER.indexOf(a), ib = CAT_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });

  const mixedFor = (key: string): boolean => nodes.some((n) => JSON.stringify(n.values[key]) !== JSON.stringify(first.values[key]));

  return (
    <div className="props-list">
      <Section title="位置与设计 (Position & Name)" open>
        {nodes.length === 1 && (
          <TextLikeRow
            label="Name (名称)" value={first.name} mono
            onCommit={(v) => post({ type: 'updateProps', nodeIds: ids, patch: { name: v } })}
          />
        )}
        <LayoutPositionEditor nodes={nodes} />
      </Section>

      {cats.map((cat) => {
        const items = visibleProps.filter((p) => p.category === cat);
        if (items.length === 0) return null;
        const open = !collapsed[cat];
        return (
          <Section key={cat} title={`${cat} (${items.length})`} open={open} onToggle={() => onToggleCat(cat)}>
            {items.map((p) => (
              <PropertyRow key={p.key} prop={p} values={nodes.map((n) => n.values[p.key])} mixed={mixedFor(p.key)} nodeOptions={state.nodeOptions} onPatch={(patch, continuous) => post({ type: 'updateProps', nodeIds: ids, patch, continuous })} />
            ))}
          </Section>
        );
      })}

      {nodes.length === 1 && first.slots.length > 0 && (
        <Section title={`子槽位布局 Slots (${first.slots.length})`} open={!collapsed.__slots} onToggle={() => onToggleCat('__slots')}>
          {first.slots.map((s) => (
            <SlotEditor key={s.id} nodeId={first.id} slot={s} />
          ))}
        </Section>
      )}
    </div>
  );
}

function WindowEditor({ win, search }: { win: WindowSpec; search: string }): React.JSX.Element {
  const fields = [
    { key: 'title', label: '窗口标题 (Title)', kind: 'text' },
    { key: 'width', label: '宽度 (Width)', kind: 'num' },
    { key: 'height', label: '高度 (Height)', kind: 'num' },
    { key: 'minWidth', label: '最小宽度 (MinWidth)', kind: 'num' },
    { key: 'minHeight', label: '最小高度 (MinHeight)', kind: 'num' },
    { key: 'theme', label: '主题 (Theme)', kind: 'theme' }
  ].filter((f) => !search || f.label.toLowerCase().includes(search));

  return (
    <div className="props-list">
      <Section title="窗体属性 Window" open>
        {fields.map((f) => {
          const val = (win as unknown as Record<string, unknown>)[f.key];
          if (f.kind === 'theme') {
            return (
              <div className="prop-row" key={f.key}>
                <span className="prop-label" title={f.key}>{f.label}</span>
                <div className="prop-editor">
                  <select value={String(val)} onChange={(e) => post({ type: 'updateWindow', patch: { theme: e.target.value } })}>
                    <option value="system">跟随系统 (system)</option>
                    <option value="light">浅色 (light)</option>
                    <option value="dark">深色 (dark)</option>
                  </select>
                </div>
              </div>
            );
          }
          return (
            <TextLikeRow
              key={f.key} label={f.label} value={String(val ?? '')} number={f.kind === 'num'} mono
              onCommit={(s) => {
                if (f.kind === 'num') {
                  const n = Number(s);
                  if (!Number.isNaN(n) && n > 0) post({ type: 'updateWindow', patch: { [f.key]: n } });
                } else {
                  post({ type: 'updateWindow', patch: { [f.key]: s } });
                }
              }}
            />
          );
        })}
      </Section>
    </div>
  );
}

function Section({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children: React.ReactNode }): React.JSX.Element {
  const [localOpen, setLocalOpen] = useState(open);
  useEffect(() => setLocalOpen(open), [open]);
  const isOpen = onToggle ? open : localOpen;
  return (
    <div className="p-section">
      <div className="p-section-header" onClick={() => onToggle ? onToggle() : setLocalOpen(!localOpen)}>
        <span>{isOpen ? '▾' : '▸'}</span><span>{title}</span>
      </div>
      {isOpen && <div className="p-section-body">{children}</div>}
    </div>
  );
}

function TextLikeRow({ label, value, onCommit, number, mono }: { label: string; value: string; onCommit: (s: string) => void; number?: boolean; mono?: boolean }): React.JSX.Element {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="prop-row">
      <span className="prop-label" title={label}>{label}</span>
      <div className="prop-editor">
        <input
          className={mono ? 'mono' : ''}
          type={number ? 'number' : 'text'}
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (number) { const n = Number(e.target.value); if (!Number.isNaN(n) && e.target.value !== '') onCommit(e.target.value); } }}
          onBlur={() => { if (draft !== value) onCommit(draft); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { onCommit(draft); (e.target as HTMLInputElement).blur(); } }}
        />
      </div>
    </div>
  );
}

function LayoutPositionEditor({ nodes }: { nodes: SelectedNodePayload[] }): React.JSX.Element {
  const first = nodes[0];
  const alignMode = String(first.values.align ?? 'none');
  if (alignMode !== 'none' && first.placement !== 'formOverlay') {
    const ids = nodes.map((n) => n.id);
    const isHorizBar = alignMode === 'top' || alignMode === 'bottom';
    const thickness = first.layout.mode === 'absolute'
      ? (isHorizBar ? first.layout.height : first.layout.width)
      : (isHorizBar
        ? (typeof first.layout.height === 'number' ? first.layout.height : 32)
        : (typeof first.layout.width === 'number' ? first.layout.width : 120));
    const changeThickness = (val: number) => {
      if (val <= 0) return;
      if (first.layout.mode === 'absolute') {
        post({ type: 'resizeNode', nodeId: first.id, patch: isHorizBar ? { height: val } : { width: val } });
      } else {
        post({ type: 'updateNodeLayoutFlow', nodeIds: ids, patch: isHorizBar ? { height: val } : { width: val } });
      }
    };
    return (
      <>
        <div className="dock-info-box">
          {alignMode === 'top' && 'alTop：顶部停靠，横向占满父容器；优先于 Left/Right 排布。'}
          {alignMode === 'bottom' && 'alBottom：底部停靠，横向占满父容器；优先于 Left/Right 排布。'}
          {alignMode === 'left' && 'alLeft：左侧停靠，占满 Top/Bottom 之外剩余高度。'}
          {alignMode === 'right' && 'alRight：右侧停靠，占满 Top/Bottom 之外剩余高度。'}
          {alignMode === 'client' && 'alClient：自动填满除其它停靠控件外的全部剩余空间。'}
        </div>
        {alignMode !== 'client' && (
          <div className="pos-grid">
            <NumCell label={isHorizBar ? 'Height 条高' : 'Width 条宽'} value={thickness} onChange={changeThickness} />
          </div>
        )}
      </>
    );
  }
  if (first.placement === 'formOverlay') {
    return (
      <div className="overlay-pos-note">浮层容器：尺寸在下方属性 Width / Height 设置，由 Viva 居中布局</div>
    );
  }
  const l = first.layout;
  if (nodes.length === 1 && l.mode === 'absolute') {
    const upd = (patch: Record<string, unknown>) => post({ type: 'resizeNode', nodeId: first.id, patch });
    return (
      <>
        <div className="pos-grid">
          <NumCell label="Left" value={l.left} onChange={(v) => upd({ left: v })} />
          <NumCell label="Top" value={l.top} onChange={(v) => upd({ top: v })} />
          <NumCell label="Width" value={l.width} onChange={(v) => upd({ width: v })} />
          <NumCell label="Height" value={l.height} onChange={(v) => upd({ height: v })} />
        </div>
        <div className="prop-row">
          <span className="prop-label">Anchors 锚点</span>
          <div className="prop-editor">
            <AnchorsDiagram anchors={l.anchors} onToggle={(k) => upd({ anchors: { [k]: !l.anchors[k] } })} />
          </div>
        </div>
        {first.parentId && (
          <div className="prop-row">
            <span />
            <button className="link-btn" onClick={() => post({ type: 'focusDesignerNode', nodeId: first.parentId! })}>选中父容器调整体对齐 (Items/Justify)</button>
          </div>
        )}
      </>
    );
  }
  if (l.mode === 'flow') {
    const ids = nodes.map((n) => n.id);
    const updFlow = (patch: Record<string, unknown>) => post({ type: 'updateNodeLayoutFlow', nodeIds: ids, patch });
    const margin = l.margin ?? [0, 0, 0, 0];
    const setMargin = (idx: number, val: number) => {
      const next: [number, number, number, number] = [margin[0], margin[1], margin[2], margin[3]];
      next[idx] = val;
      updFlow({ margin: next });
    };
    return (
      <>
        <div className="prop-row">
          <span className="prop-label" title="对应 Viva .Self(...)（交叉轴对齐，Align=None 时生效）">交叉轴对齐 (Self)</span>
          <div className="prop-editor">
            <select value={l.alignSelf || ''} onChange={(e) => updFlow({ alignSelf: e.target.value })}>
              <option value="">默认（跟随容器 Items）</option>
              <option value="start">起始对齐 (ui.Start)</option>
              <option value="center">居中对齐 (ui.Center)</option>
              <option value="end">末尾对齐 (ui.End)</option>
              <option value="stretch">拉伸铺满 (ui.Stretch)</option>
              <option value="baseline">文本基线对齐 (ui.Baseline)</option>
            </select>
          </div>
        </div>
        <div className="pos-grid">
          <FlowSizeSelect label="宽度" value={l.width} onChange={(v) => updFlow({ width: v })} />
          <FlowSizeSelect label="高度" value={l.height} onChange={(v) => updFlow({ height: v })} />
          <NumCell label="Grow" value={l.grow ?? 0} onChange={(v) => updFlow({ grow: v })} />
          <NumCell label="Shrink" value={l.shrink ?? 1} onChange={(v) => updFlow({ shrink: v })} />
        </div>
        <div className="margin-box">
          <div className="margin-title">外边距 Margin（上 / 右 / 下 / 左）</div>
          <div className="margin-grid">
            <NumCell label="上" value={margin[0]} onChange={(v) => setMargin(0, v)} />
            <NumCell label="右" value={margin[1]} onChange={(v) => setMargin(1, v)} />
            <NumCell label="下" value={margin[2]} onChange={(v) => setMargin(2, v)} />
            <NumCell label="左" value={margin[3]} onChange={(v) => setMargin(3, v)} />
          </div>
        </div>
      </>
    );
  }
  return <div className="overlay-pos-note">多选混排布局项请在画布上拖动或对齐</div>;
}

function FlowSizeSelect({ label, value, onChange }: { label: string; value: number | 'auto' | 'fill' | undefined; onChange: (v: number | 'auto' | 'fill') => void }): React.JSX.Element {
  const v = value === undefined ? 'auto' : String(value);
  const isPreset = v === 'auto' || v === 'fill';
  return (
    <label className="num-cell">
      <span>{label}</span>
      <select value={isPreset ? v : 'custom'} onChange={(e) => {
        if (e.target.value === 'auto' || e.target.value === 'fill') onChange(e.target.value);
        else if (e.target.value === 'custom' && isPreset) onChange(80);
      }}>
        <option value="auto">auto 自适应</option>
        <option value="fill">fill 填满</option>
        <option value="custom">{isPreset ? '数值…' : v}</option>
      </select>
      {!isPreset && <input className="flow-num" type="number" value={value} onChange={(e) => { const n = Number(e.target.value); if (n > 0) onChange(n); }} />}
    </label>
  );
}

function NumCell({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }): React.JSX.Element {
  return (
    <label className="num-cell">
      <span>{label}</span>
      <input type="number" value={Math.round(value * 100) / 100} onChange={(e) => { const n = Number(e.target.value); if (!Number.isNaN(n) && e.target.value !== '') onChange(n); }} />
    </label>
  );
}

function FlowWidthCell({ label, value, onChange }: { label: string; value: number | 'auto' | 'fill' | undefined; onChange: (v: number | 'auto' | 'fill') => void }): React.JSX.Element {
  return (
    <label className="num-cell">
      <span>{label}</span>
      <input type="text" value={value === undefined ? 'auto' : String(value)} onChange={(e) => {
        const t = e.target.value.trim();
        if (t === 'fill' || t === 'auto') onChange(t);
        else if (t !== '' && !Number.isNaN(Number(t)) && Number(t) > 0) onChange(Number(t));
      }} />
    </label>
  );
}

function AnchorsDiagram({ anchors, onToggle }: { anchors: { left: boolean; top: boolean; right: boolean; bottom: boolean }; onToggle: (k: 'left' | 'top' | 'right' | 'bottom') => void }): React.JSX.Element {
  return (
    <div className="anchors-wrap" title="点击切换四边锚定（对应 Delphi Anchors）">
      <div className="anchor-diagram">
        <div className="ad-box" />
        {(['top', 'bottom', 'left', 'right'] as const).map((k) => (
          <button
            key={k} title={`ak${k.charAt(0).toUpperCase() + k.slice(1)}`}
            className={`ad-pin ad-${k} ${anchors[k] ? 'on' : ''}`}
            onClick={() => onToggle(k)}
          />
        ))}
      </div>
      <span className="ad-hint">{['left', 'top', 'right', 'bottom'].filter((k) => anchors[k as keyof typeof anchors]).map((k) => k[0].toUpperCase()).join('·') || '自由'}</span>
    </div>
  );
}

function PropertyRow({ prop, values, mixed, nodeOptions, onPatch }: {
  prop: PropertyViewSpec; values: unknown[]; mixed: boolean; nodeOptions: { id: string; label: string }[];
  onPatch: (patch: Record<string, unknown>, continuous?: boolean) => void;
}): React.JSX.Element | null {
  const val = values[0];
  const nonDefault = JSON.stringify(val) !== JSON.stringify(prop.default) && !mixed;
  const editor = renderEditor();

  return (
    <div className="prop-row">
      <span className={`prop-label ${nonDefault ? 'non-default' : ''}`} title={`${prop.description ? prop.description + '\n' : ''}${prop.key}（双击标签恢复默认）`} onDoubleClick={() => { if (nonDefault) onPatch({ [prop.key]: prop.default }); }}>
        {prop.label}
      </span>
      <div className="prop-editor">
        {editor}
        {nonDefault && <button className="reset-btn" title="恢复默认值" onClick={() => onPatch({ [prop.key]: prop.default })}>↺</button>}
      </div>
    </div>
  );

  function renderEditor(): React.ReactNode {
    const t = prop.type;
    switch (t.kind) {
      case 'bool':
        return (
          <input
            type="checkbox"
            checked={!mixed && Boolean(val)}
            ref={(el) => { if (el) el.indeterminate = mixed; }}
            onChange={(e) => onPatch({ [prop.key]: e.target.checked })}
          />
        );
      case 'number':
        return <NumberPropInput value={mixed ? '' : Number(val ?? 0)} placeholder={mixed ? '(多值)' : ''} min={t.min} max={t.max} step={t.step} onCommit={(n) => onPatch({ [prop.key]: n }, true)} />;
      case 'enum':
        return (
          <select value={mixed ? '__mixed__' : String(val)} onChange={(e) => { if (e.target.value !== '__mixed__') onPatch({ [prop.key]: e.target.value }); }}>
            {mixed && <option value="__mixed__">（多值不同）</option>}
            {t.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        );
      case 'color': {
        const hex = normalizeHex(String(val ?? '#000000'));
        return (
          <div className="color-editor">
            <input type="color" value={hex.slice(0, 7)} onChange={(e) => onPatch({ [prop.key]: e.target.value }, true)} />
            <TextLikeRaw value={mixed ? '' : String(val)} placeholder={mixed ? '(多值)' : '#RRGGBB'} onCommit={(s) => { if (/^#?[0-9a-fA-F]{3,8}$/.test(s.trim())) onPatch({ [prop.key]: s.trim().startsWith('#') ? s.trim() : '#' + s.trim() }); }} />
          </div>
        );
      }
      case 'stringList': {
        const list = Array.isArray(val) ? val.map(String) : [];
        return <StringListEditor items={list} mixed={mixed} onCommit={(arr) => onPatch({ [prop.key]: arr })} />;
      }
      case 'icon': {
        const cur = String(val ?? '');
        return (
          <div className="icon-editor">
            <select value={cur && !cur.includes('{') ? cur : '__custom'} onChange={(e) => { if (e.target.value !== '__custom') onPatch({ [prop.key]: e.target.value }); }}>
              <option value="">（无图标）</option>
              {['menu', 'plus', 'close', 'check', 'arrowRight', 'circle'].map((k) => <option key={k} value={k}>{k}</option>)}
              {(cur && (!ICON_KEYS_SET.has(cur)) || cur.includes('{')) && <option value="__custom">自定义表达式…</option>}
            </select>
            {(cur.includes('{') || cur === '__custom') && (
              <input className="mono" defaultValue={cur} placeholder="gfx.Icon{...}" onBlur={(e) => onPatch({ [prop.key]: e.target.value })} />
            )}
          </div>
        );
      }
      case 'objectList': {
        return <ObjectListEditor prop={prop} value={val} onCommit={(arr) => onPatch({ [prop.key]: arr })} />;
      }
      case 'goExpr':
        return <TextLikeRaw value={mixed ? '' : String(val ?? '')} mono placeholder={mixed ? '(多值)' : 'Go 表达式'} onCommit={(s) => onPatch({ [prop.key]: s })} />;
      case 'nodeRef':
        return (
          <select value={String(val ?? '')} onChange={(e) => onPatch({ [prop.key]: e.target.value })}>
            <option value="">（未选择）</option>
            {nodeOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        );
      default:
        return <TextLikeRaw value={mixed ? '' : String(val ?? '')} placeholder={mixed ? '(多值不同)' : ''} onCommit={(s) => onPatch({ [prop.key]: s })} />;
    }
  }
}

function NumberPropInput({ value, placeholder, min, max, step, onCommit }: { value: number | ''; placeholder: string; min?: number; max?: number; step?: number; onCommit: (n: number) => void }): React.JSX.Element {
  const [draft, setDraft] = useState(value === '' ? '' : String(value));
  useEffect(() => { setDraft(value === '' ? '' : String(value)); }, [value]);
  return (
    <input
      type="number" min={min} max={max} step={step ?? 1} placeholder={placeholder}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && !Number.isNaN(n)) onCommit(n);
      }}
    />
  );
}

function TextLikeRaw({ value, onCommit, placeholder, mono }: { value: string; onCommit: (s: string) => void; placeholder?: string; mono?: boolean }): React.JSX.Element {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      className={mono ? 'mono' : ''} value={draft} placeholder={placeholder}
      onChange={(e) => { setDraft(e.target.value); onCommit(e.target.value); }}
    />
  );
}

function normalizeHex(s: string): string {
  const clean = s.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  return '#' + full.slice(0, 6).toLowerCase();
}

function StringListEditor({ items, mixed, onCommit }: { items: string[]; mixed: boolean; onCommit: (items: string[]) => void }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(items.join('\n'));
  useEffect(() => { setDraft(items.join('\n')); }, [items.join('\n')]);
  return (
    <div className="strlist-editor">
      {expanded ? (
        <>
          <textarea rows={4} value={draft} placeholder="每行一项" onChange={(e) => setDraft(e.target.value)} />
          <div className="strlist-actions">
            <button onClick={() => { onCommit(draft.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean)); setExpanded(false); }}>确定</button>
            <button className="secondary" onClick={() => { setDraft(items.join('\n')); setExpanded(false); }}>取消</button>
          </div>
        </>
      ) : (
        <div className="strlist-summary" onClick={() => setExpanded(true)} title="点击编辑列表（每行一项）">
          {mixed ? '(多值不同)' : items.length ? items.join(', ') : '(空列表)'}
          <button className="ellipsis-btn" onClick={(e) => { e.stopPropagation(); setExpanded(true); }}>…</button>
        </div>
      )}
    </div>
  );
}


const ICON_KEYS_SET = new Set(['menu', 'plus', 'close', 'check', 'arrowRight', 'circle']);

function ObjectListEditor({ prop, value, onCommit }: {
  prop: PropertySpec; value: unknown; onCommit: (items: Record<string, unknown>[]) => void;
}): React.JSX.Element {
  const items = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  const [expanded, setExpanded] = useState<Record<number, boolean>>({ 0: true });
  const fields = prop.type.kind === 'objectList' ? prop.type.itemFields : [];

  const updateAt = (idx: number, patchItem: Record<string, unknown>) => {
    const next = items.map((it, i) => (i === idx ? { ...it, ...patchItem } : it));
    onCommit(next);
  };
  const removeAt = (idx: number) => onCommit(items.filter((_, i) => i !== idx));
  const moveAt = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= items.length) return;
    const next = items.slice();
    const tmp = next[idx]; next[idx] = next[j]; next[j] = tmp;
    onCommit(next);
  };
  const addItem = () => {
    const fresh: Record<string, unknown> = {};
    for (const f of fields) fresh[f.key] = f.default !== undefined ? f.default : '';
    const next = [...items, fresh];
    onCommit(next);
    setExpanded((prev) => ({ ...prev, [next.length - 1]: true }));
  };

  const summaryOf = (it: Record<string, unknown>, idx: number): string => {
    const firstStr = fields.find((f) => f.type.kind === 'string');
    const v = firstStr ? it[firstStr.key] : undefined;
    const s = v !== undefined && String(v) !== '' ? String(v) : `${idx + 1}`;
    return `${idx + 1}. ${s.slice(0, 24)}`;
  };

  return (
    <div className="objlist-editor">
      <div className="objlist-toolbar">
        <span>{items.length} 项</span>
        <button type="button" className="secondary" onClick={addItem}>+ 添加</button>
      </div>
      {items.map((it, idx) => {
        const isOpen = Boolean(expanded[idx]);
        return (
          <div className="objlist-item" key={idx}>
            <div className="objlist-item-head">
              <span className="objlist-summary" onClick={() => setExpanded((p) => ({ ...p, [idx]: !p[idx] }))}>{isOpen ? '▾' : '▸'} {summaryOf(it, idx)}</span>
              <button type="button" disabled={idx === 0} title="上移" onClick={() => moveAt(idx, -1)}>↑</button>
              <button type="button" disabled={idx === items.length - 1} title="下移" onClick={() => moveAt(idx, 1)}>↓</button>
              <button type="button" title="删除此项" onClick={() => removeAt(idx)}>×</button>
            </div>
            {isOpen && (
              <div className="objlist-item-body">
                {fields.filter((f) => dependsSatisfied(f.dependsOn, it)).map((f) => (
                  <div className="objlist-field" key={f.key}>
                    <label>{f.label}</label>
                    <ItemFieldInput field={f} value={it[f.key] !== undefined ? it[f.key] : f.default} onChange={(v) => updateAt(idx, { [f.key]: v })} />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ItemFieldInput({ field, value, onChange }: { field: PropertySpec; value: unknown; onChange: (v: unknown) => void }): React.JSX.Element {
  const t = field.type;
  switch (t.kind) {
    case 'bool':
      return <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />;
    case 'number':
      return <NumberPropInput value={Number(value ?? 0)} placeholder="" min={t.min} max={t.max} step={t.step} onCommit={(n) => onChange(n)} />;
    case 'enum':
      return (
        <select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
          {t.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case 'color':
      return (
        <input type="color" value={normalizeHex(String(value ?? '#000000')).slice(0, 7)} onChange={(e) => onChange(e.target.value)} />
      );
    case 'stringList':
      return <input defaultValue={Array.isArray(value) ? value.map(String).join(', ') : ''} placeholder="逗号分隔" onBlur={(e) => onChange(e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean))} />;
    case 'icon':
      return <input value={String(value ?? '')} placeholder="menu / gfx.Icon 表达式" onChange={(e) => onChange(e.target.value)} />;
    default:
      return <input type="text" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  }
}

function SlotEditor({ nodeId, slot }: { nodeId: string; slot: SelectedNodePayload['slots'][number] }): React.JSX.Element {
  const l = slot.layout;
  return (
    <div className="slot-editor">
      <div className="slot-title">{slot.label} ({slot.childCount} 个子项)</div>
      <div className="slot-fields">
        <label>模式
          <select value={l.mode} onChange={(e) => post({ type: 'updateSlotLayout', nodeId, slotId: slot.id, patch: { mode: e.target.value } })}>
            <option value="flow">流式 flow</option>
            <option value="absolute">自由 absolute</option>
          </select>
        </label>
        {l.mode === 'flow' && (
          <label>方向
            <select value={l.direction || 'column'} onChange={(e) => post({ type: 'updateSlotLayout', nodeId, slotId: slot.id, patch: { direction: e.target.value } })}>
              <option value="column">纵向 column</option>
              <option value="row">横向 row</option>
            </select>
          </label>
        )}
        {l.mode === 'flow' && (
          <label>间距
            <input type="number" value={l.gap ?? 0} onChange={(e) => post({ type: 'updateSlotLayout', nodeId, slotId: slot.id, patch: { gap: Number(e.target.value) } })} />
          </label>
        )}
        <label>内边距
          <input type="number" value={l.pad ?? 0} onChange={(e) => post({ type: 'updateSlotLayout', nodeId, slotId: slot.id, patch: { pad: Number(e.target.value) } })} />
        </label>
      </div>
    </div>
  );
}

function EventsTab({ nodes, compatible, search }: { nodes: SelectedNodePayload[]; compatible: string[]; search: string }): React.JSX.Element {
  if (nodes.length > 1) return <div className="empty-state">多选状态下请逐个控件绑定事件（画布双击控件也可生成默认事件）</div>;
  const n = nodes[0];
  const evs = n.events.filter((ev) => !search || ev.label.toLowerCase().includes(search) || ev.description.toLowerCase().includes(search));
  return (
    <div className="events-tab">
      <div className="events-hint">双击行或点击 <b>…</b> 生成/跳转到 <code>xxx.go</code>；也可从下拉中绑定已有方法。</div>
      <datalist id="vivav-handlers-list">
        {compatible.map((m) => <option key={m} value={m} />)}
      </datalist>
      {evs.map((ev) => (
        <EventRow key={`${n.id}:${ev.id}:${ev.bound}`} nodeId={n.id} ev={ev} />
      ))}
      {evs.length === 0 && <div className="empty-state">当前控件没有匹配的事件</div>}
    </div>
  );
}

function EventRow({ nodeId, ev }: { nodeId: string; ev: SelectedNodePayload['events'][number] }): React.JSX.Element {
  const [draft, setDraft] = useState(ev.bound);
  const [editing, setEditing] = useState(false);
  return (
    <div
      className={`event-row ${ev.bound ? 'bound' : ''}`}
      onDoubleClick={() => post({ type: 'triggerEvent', nodeId, eventId: ev.id, action: 'activate' })}
      title={`${ev.description}${ev.bound ? '\n双击跳转到 ' + ev.bound : `\n双击生成默认方法 ${ev.defaultMethodName}`}`}
    >
      <div className="ev-name">
        <span>{ev.label}</span>
        <small>{ev.description}</small>
      </div>
      <div className="ev-value">
        {editing ? (
          <input
            autoFocus list="vivav-handlers-list" value={draft} placeholder={ev.defaultMethodName}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              setEditing(false);
              const trimmed = draft.trim();
              if (trimmed && trimmed !== ev.bound) post({ type: 'bindEventName', nodeId, eventId: ev.id, methodName: trimmed });
              else setDraft(ev.bound);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') { setDraft(ev.bound); setEditing(false); }
            }}
          />
        ) : (
          <span className="ev-display" onClick={() => setEditing(true)}>{ev.bound || <em>{ev.defaultMethodName}</em>}</span>
        )}
      </div>
      <div className="ev-actions">
        {ev.bound && <button className="secondary ev-btn" title="解除绑定（保留 xxx.go 代码）" onClick={(e) => { e.stopPropagation(); post({ type: 'triggerEvent', nodeId, eventId: ev.id, action: 'clear' }); }}>×</button>}
        <button className="secondary ev-btn" title="生成事件方法或跳转到实现" onClick={(e) => { e.stopPropagation(); post({ type: 'triggerEvent', nodeId, eventId: ev.id, action: 'activate' }); }}>…</button>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
