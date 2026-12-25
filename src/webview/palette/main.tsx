import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HostToPaletteMessage, PaletteItemView, PaletteToHostMessage, PaletteViewMode } from '../../shared/protocol';
import { PALETTE_DRAG_MIME } from '../../shared/protocol';
import { vs } from '../shared/vscodeApi';
import '../shared/common.css';
import './style.css';

interface SavedState {
  mode?: PaletteViewMode;
  showPresets?: boolean;
  recentIds?: string[];
}

const saved = vs().getState<SavedState>() || {};

function App(): React.JSX.Element {
  const [mode, setMode] = useState<PaletteViewMode>(saved.mode || 'functional');
  const [showPresets, setShowPresets] = useState<boolean>(saved.showPresets ?? true);
  const [recentIds, setRecentIds] = useState<string[]>(saved.recentIds || []);
  const [functionalItems, setFunctionalItems] = useState<PaletteItemView[]>([]);
  const [docItems, setDocItems] = useState<PaletteItemView[]>([]);
  const [groups, setGroups] = useState<{ id: string; title: string; titleEn: string }[]>([]);
  const [docCategories, setDocCategories] = useState<{ id: string; title: string }[]>([]);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selectedCard, setSelectedCard] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  useEffect(() => {
    vs().setState({ mode, showPresets, recentIds } satisfies SavedState);
  }, [mode, showPresets, recentIds]);

  useEffect(() => {
    const handler = (ev: MessageEvent) => {
      const msg = ev.data as HostToPaletteMessage;
      if (msg.type === 'paletteInit') {
        setFunctionalItems(msg.functionalItems);
        setDocItems(msg.docItems);
        setGroups(msg.groups);
        setDocCategories(msg.docCategories);
      }
    };
    window.addEventListener('message', handler);
    vs().postMessage({ type: 'ready' } satisfies PaletteToHostMessage);
    return () => window.removeEventListener('message', handler);
  }, []);

  const noteRecent = (id: string) => {
    setRecentIds((prev) => [id, ...prev.filter((x) => x !== id)].slice(0, 10));
  };

  const matches = (it: PaletteItemView): boolean => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      it.titleZh.toLowerCase().includes(q) ||
      it.titleEn.toLowerCase().includes(q) ||
      (it.keywords || []).some((k) => k.toLowerCase().includes(q))
    );
  };

  const groupsToRender = useMemo(() => {
    if (mode === 'doc') {
      return docCategories.map((c) => ({
        key: c.id, title: c.title,
        items: docItems.filter((i) => i.docCategory === c.id && matches(i))
      }));
    }
    const out: { key: string; title: string; items: PaletteItemView[] }[] = [];
    const recent = recentIds.map((id) => functionalItems.find((i) => i.id === id)).filter(Boolean) as PaletteItemView[];
    const filteredRecent = recent.filter(matches);
    if (filteredRecent.length > 0) {
      out.push({ key: '__recent__', title: '最近使用', items: filteredRecent });
    }
    for (const g of groups) {
      let items = functionalItems.filter((i) => i.functionalGroup === g.id && matches(i));
      if (!showPresets) items = items.filter((i) => i.origin !== 'preset');
      if (search.trim()) {
        // Also show matching presets of matching controls when searching explicitly
        const extra = functionalItems.filter((i) => i.origin === 'preset' && i.functionalGroup === g.id && matches(i));
        items = [...items.filter((i) => i.origin !== 'preset'), ...extra.filter((x) => !items.includes(x))];
      }
      out.push({ key: g.id, title: `${g.title} ${g.titleEn}`, items });
    }
    return out.filter((g) => g.items.length > 0 || search.trim().length === 0);
  }, [mode, functionalItems, docItems, groups, docCategories, search, showPresets, recentIds]);

  const allGroupKeys = groupsToRender.map((g) => g.key);

  const renderCard = (item: PaletteItemView) => {
    const isContainer = item.isContainer;
    const docUrl = item.catalogId ? `https://vivaui.dev/zh/ui/${item.catalogId}/` : undefined;
    return (
      <div
        key={item.id}
        className={`palette-card ${selectedCard === item.id ? 'selected' : ''} ${draggingId === item.id ? 'dragging' : ''}`}
        draggable
        data-testid={`palette-card-${item.id}`}
        title={`${item.titleZh} (${item.titleEn})${isContainer ? ' · 可放置子控件的容器' : ''}\n按住拖到画布，或双击放入`}
        onClick={() => setSelectedCard(item.id)}
        onDoubleClick={() => {
          noteRecent(item.id);
          vs().postMessage({ type: 'palettePlaceAt', paletteItemId: item.id } satisfies PaletteToHostMessage);
        }}
        onDragStart={(e) => {
          const payload = JSON.stringify({ paletteItemId: item.id });
          e.dataTransfer.setData(PALETTE_DRAG_MIME, payload);
          e.dataTransfer.setData('text/plain', `vivav-palette:${item.id}`);
          e.dataTransfer.effectAllowed = 'copy';
          setDraggingId(item.id);
          noteRecent(item.id);
          vs().postMessage({ type: 'paletteDragStart', paletteItemId: item.id } satisfies PaletteToHostMessage);
        }}
        onDragEnd={() => {
          setDraggingId(null);
          vs().postMessage({ type: 'paletteDragEnd' } satisfies PaletteToHostMessage);
        }}
      >
        <span className={`p-icon ${isContainer ? 'container-icon' : ''}`}>{iconGlyph(item.icon)}</span>
        <span className="p-text">
          <span className="p-zh">{item.titleZh}</span>
          <span className="p-en">{item.titleEn}</span>
        </span>
        {isContainer && <span className="p-container-mark" title="容器：可往里拖控件">▣</span>}
        {item.badge && item.badge !== '文档' && <span className={`p-badge badge-${item.origin}`}>{item.badge}</span>}
        {docUrl && (
          <a className="p-doc" href={docUrl} target="_blank" rel="noreferrer" title="打开官方文档" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>?</a>
        )}
        <button
          className="p-add"
          title="放入当前容器（或双击卡片）"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            noteRecent(item.id);
            vs().postMessage({ type: 'palettePlaceAt', paletteItemId: item.id } satisfies PaletteToHostMessage);
          }}
        >+</button>
      </div>
    );
  };

  return (
    <div className="palette-root">
      <div className="palette-top">
        <div className="seg-group">
          <button className={mode === 'functional' ? 'active-seg' : 'secondary'} onClick={() => setMode('functional')}>功能分类</button>
          <button className={mode === 'doc' ? 'active-seg' : 'secondary'} onClick={() => setMode('doc')}>官网分类</button>
        </div>
        <input className="palette-search" placeholder="搜索控件、容器、ui.Column…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="palette-subbar">
          <label className="mini-check">
            <input type="checkbox" checked={showPresets} onChange={(e) => setShowPresets(e.target.checked)} /> 预设样式
          </label>
          <div className="sub-actions">
            <button className="link-btn" onClick={() => { const next: Record<string, boolean> = {}; for (const k of allGroupKeys) next[k] = false; setCollapsed(next); }}>全展开</button>
            <button className="link-btn" onClick={() => { const next: Record<string, boolean> = {}; for (const k of allGroupKeys) next[k] = true; setCollapsed(next); }}>全折叠</button>
          </div>
        </div>
      </div>
      <div className="palette-scroll">
        {groupsToRender.map((g) => {
          const isCollapsed = Boolean(collapsed[g.key]);
          return (
            <div className="p-group" key={g.key}>
              <div className="p-group-header" onClick={() => setCollapsed((c) => ({ ...c, [g.key]: !c[g.key] }))}>
                <span className="chevron">{isCollapsed ? '▸' : '▾'}</span>
                <span className="g-title">{g.title}</span>
                <span className="g-count">{g.items.length}</span>
              </div>
              {!isCollapsed && <div className="p-group-items">{g.items.map(renderCard)}</div>}
            </div>
          );
        })}
        {groupsToRender.length === 0 && <div className="empty-hint">没有匹配的控件或容器</div>}
      </div>
    </div>
  );
}

function iconGlyph(icon: string): string {
  switch (icon) {
    case 'container': return '▦';
    case 'card': return '▣';
    case 'text': return 'T';
    case 'label': return 'L';
    case 'button': return '⏺';
    case 'input': return '▭';
    case 'textarea': return '▤';
    case 'checkbox': return '☑';
    case 'radio': return '◉';
    case 'switch': return '◐';
    case 'select': return '▾';
    case 'slider': return '─';
    case 'progress': return '◔';
    case 'modal': return '❐';
    case 'drawer': return '◫';
    case 'tabs': return '⧉';
    default: return '◻';
  }
}

createRoot(document.getElementById('root')!).render(<App />);
