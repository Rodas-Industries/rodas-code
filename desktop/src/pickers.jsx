import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, LoaderCircle, Plus, RefreshCw, Search } from 'lucide-react';

const titles = { default: 'Default', none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const descriptions = { default: 'Let the provider choose', none: 'Disable reasoning', minimal: 'Minimal reasoning, fastest response', low: 'Less reasoning, faster response', medium: 'Balance depth and speed', high: 'More reasoning for difficult tasks', xhigh: 'Extended reasoning, more time and tokens', max: 'Maximum effort, more time and tokens' };
export const reasoningTitle = effort => titles[effort] || effort;

function Dropdown({ anchor, close, children, className = '' }) {
  const panel = useRef();
  const [position, setPosition] = useState({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(className === 'reasoning-dropdown' ? 310 : 420, innerWidth - 32);
      const above = rect.top > 280;
      setPosition({ width, left: Math.max(16, Math.min(rect.left, innerWidth - width - 16)), ...(above ? { bottom: innerHeight - rect.top + 8, maxHeight: rect.top - 60 } : { top: rect.bottom + 8, maxHeight: innerHeight - rect.bottom - 24 }) });
    };
    place();
    const observer = new ResizeObserver(place);
    if (anchor.current) observer.observe(anchor.current);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor, className]);
  useEffect(() => {
    const outside = event => { if (!panel.current?.contains(event.target) && !anchor.current?.contains(event.target)) close(); };
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside); document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); document.removeEventListener('keydown', escape, true); };
  }, [anchor, close]);
  useEffect(() => {
    if (position.visibility === 'hidden') return;
    (panel.current?.querySelector('input') || panel.current?.querySelector('button[aria-selected="true"]') || panel.current?.querySelector('button'))?.focus();
  }, [position.visibility]);
  return createPortal(<div ref={panel} className={'anchored-dropdown ' + className} style={position}>{children}</div>, document.body);
}

export function ModelPicker({ state, call, close, anchor }) {
  const [catalog, setCatalog] = useState(() => ({ models: state.providers.flatMap(p => [...new Set([p.model, ...(p.enabledModels || [])].filter(Boolean))].map(id => ({ id, provider: p.name, providerLabel: p.label, protocol: p.modelProtocols?.[id] || p.protocol }))), errors: [] })), [query, setQuery] = useState(''), [index, setIndex] = useState(0), [error, setError] = useState(''), [loading, setLoading] = useState(true), [choosing, setChoosing] = useState(false);
  const mounted = useRef(true), list = useRef();
  const provider = state.session?.profile || state.activeProfile;
  const current = state.session?.model || state.providers.find(p => p.name === provider)?.model;
  async function load(refresh = false) {
    setError(''); setLoading(true);
    try {
      const result = await window.rodas.invoke('models', { refresh });
      if (!mounted.current) return;
      setCatalog(result); setIndex(Math.max(0, result.models.findIndex(item => item.provider === provider && item.id === current)));
    } catch (err) { if (mounted.current) setError(err.message); }
    finally { if (mounted.current) setLoading(false); }
  }
  useEffect(() => { mounted.current = true; load(); return () => { mounted.current = false; }; }, []);
  const filtered = (catalog?.models || []).filter(item => (item.id + ' ' + item.providerLabel + ' ' + item.provider).toLowerCase().includes(query.toLowerCase()));
  const custom = !!query.trim() && !filtered.some(item => item.id === query.trim()) && !!provider;
  const count = filtered.length + (custom ? 1 : 0);
  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => { list.current?.querySelector('[data-focused="true"]')?.scrollIntoView({ block: 'nearest' }); }, [index, catalog]);
  async function choose(item) {
    if (choosing) return;
    setChoosing(true);
    if (await call('switchModel', { provider: item.provider, model: item.id })) { close(); anchor.current?.focus(); }
    else setChoosing(false);
  }
  return <Dropdown anchor={anchor} close={close} className="model-dropdown">
    <div className="dropdown-heading"><span>Model</span><span>{state.providers.length} provider{state.providers.length === 1 ? '' : 's'}</span></div>
    <div className="model-search"><Search size={15}/><input role="combobox" aria-label="Search models" aria-expanded="true" aria-controls="model-options" aria-autocomplete="list" aria-activedescendant={count ? 'model-option-' + index : undefined} placeholder="Search models or providers" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { event.preventDefault(); setIndex(i => event.key === 'Home' ? 0 : event.key === 'End' ? Math.max(0, count - 1) : Math.max(0, Math.min(count - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))); }
      if (event.key === 'Enter') { event.preventDefault(); if (filtered[index]) choose(filtered[index]); else if (custom) choose({ provider, id: query.trim() }); }
    }}/>{loading ? <LoaderCircle size={14} className="spin"/> : <kbd>↑ ↓</kbd>}</div>
    {error && <p className="inline-error">{error}</p>}
    <div ref={list} className="model-list" role="listbox" id="model-options" aria-label="Models" aria-busy={loading}>
      {!catalog && loading && <div className="empty-list">Loading models...</div>}
      {filtered.map((item, i) => <button id={'model-option-' + i} key={item.provider + '/' + item.id} role="option" tabIndex={-1} aria-selected={provider === item.provider && current === item.id} data-focused={i === index} disabled={choosing} className={i === index ? 'focused' : ''} onMouseDown={e => e.preventDefault()} onMouseMove={() => setIndex(i)} onClick={() => choose(item)}>
        <span className="model-option-text"><strong>{item.id}</strong><small>{item.providerLabel}<span>{item.protocol}{item.stale ? ' · cached' : ''}</span></small></span>{provider === item.provider && current === item.id && <Check size={16} className="accent"/>}
      </button>)}
      {catalog && !filtered.length && !custom && <div className="empty-list">No models found. Add a provider in Settings.</div>}
      {custom && <button id={'model-option-' + filtered.length} role="option" aria-selected="false" tabIndex={-1} data-focused={index === filtered.length} className={index === filtered.length ? 'focused' : ''} disabled={choosing} onMouseDown={e => e.preventDefault()} onMouseMove={() => setIndex(filtered.length)} onClick={() => choose({ provider, id: query.trim() })}><Plus size={15}/><span className="model-option-text"><strong>Use {query.trim()}</strong><small>Custom model on {provider}</small></span></button>}
    </div>
    {!!catalog?.errors.length && <div className="discovery-errors">{catalog.errors.map(item => <p key={item.provider}>{item.provider}: {item.message}</p>)}</div>}
    <footer><span>{choosing ? 'Switching model...' : 'Conversation history is kept'}</span><button disabled={loading || choosing} onClick={() => load(true)}><RefreshCw size={12}/>Refresh</button></footer>
  </Dropdown>;
}

export function ReasoningPicker({ state, call, close, anchor }) {
  const [saving, setSaving] = useState(false);
  const reasoning = state.reasoning;
  const levels = ['default', ...(reasoning?.levels || [])];
  return <Dropdown anchor={anchor} close={close} className="reasoning-dropdown">
    <div className="dropdown-heading"><span>Reasoning effort</span><ChevronDown size={13}/></div>
    <div className="reasoning-options" role="listbox" aria-label="Reasoning effort" onKeyDown={event => {
      const options = [...event.currentTarget.querySelectorAll('button')], i = options.indexOf(document.activeElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { event.preventDefault(); options[event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (i + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus(); }
    }}>{levels.map(level => <button key={level} role="option" aria-selected={reasoning?.effort === level} disabled={saving} onClick={async () => { setSaving(true); if (await call('setReasoning', { effort: level })) { close(); anchor.current?.focus(); } else setSaving(false); }}><span><strong>{titles[level]}</strong><small>{descriptions[level]}</small></span>{reasoning?.effort === level && <Check size={15}/>}</button>)}</div>
    <footer><span>{reasoning?.known && !reasoning.levels.length ? 'No reasoning controls reported for this model' : reasoning?.known ? 'Saved for this model and provider' : 'Provider support may vary'}</span></footer>
  </Dropdown>;
}

export function ProtocolPicker({ state, call, close, anchor }) {
  const [saving, setSaving] = useState(false);
  const provider = state.session?.profile || state.activeProfile;
  const saved = state.providers.find(item => item.name === provider);
  const model = state.session?.model || saved?.model;
  const selected = saved?.modelProtocols?.[model] || 'default';
  return <Dropdown anchor={anchor} close={close} className="reasoning-dropdown">
    <div className="dropdown-heading"><span>API protocol</span><ChevronDown size={13}/></div>
    <div className="reasoning-options" role="listbox" aria-label="API protocol" onKeyDown={event => {
      const options = [...event.currentTarget.querySelectorAll('button')];
      const index = options.indexOf(document.activeElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        options[event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
      }
    }}>{['default', ...state.protocols].map(protocol => <button key={protocol} role="option" aria-selected={selected === protocol} disabled={saving || !model} onClick={async () => {
      setSaving(true);
      if (await call('setProtocol', { protocol })) { close(); anchor.current?.focus(); }
      else setSaving(false);
    }}><span><strong>{protocol === 'default' ? 'Provider default' : protocol}</strong><small>{protocol === 'default' ? saved?.protocol : 'Use this API for ' + model}</small></span>{selected === protocol && <Check size={15}/>}</button>)}</div>
    <footer><span>Saved for {provider} / {model || 'select a model'}</span></footer>
  </Dropdown>;
}
