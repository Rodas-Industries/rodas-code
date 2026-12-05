import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export function useConversationScroll(key) {
  const scroll = useRef(null), content = useRef(null), follow = useRef(true);
  const previous = useRef({ top: 0, height: 0 }), expected = useRef(null);
  const [showLatest, setShowLatest] = useState(false);
  const update = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    if (el.scrollTop < previous.current.top - 1 && el.scrollHeight >= previous.current.height && (expected.current === null || Math.abs(el.scrollTop - expected.current) >= 2)) follow.current = false;
    if (follow.current) { el.scrollTop = el.scrollHeight; expected.current = el.scrollTop; }
    previous.current = { top: el.scrollTop, height: el.scrollHeight };
    setShowLatest(el.scrollHeight - el.scrollTop - el.clientHeight > 120);
  }, []);
  const jumpToLatest = useCallback(() => { follow.current = true; previous.current = { top: 0, height: 0 }; update(); }, [update]);
  useLayoutEffect(() => { follow.current = true; previous.current = { top: 0, height: 0 }; expected.current = null; update(); }, [key, update]);
  useLayoutEffect(update);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(update);
    if (scroll.current) observer.observe(scroll.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [key, update]);
  const onScroll = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (expected.current !== null && Math.abs(el.scrollTop - expected.current) < 2) expected.current = null;
    else if (el.scrollTop < previous.current.top - 1 && el.scrollHeight >= previous.current.height) follow.current = false;
    if (distance < 24) follow.current = true;
    previous.current = { top: el.scrollTop, height: el.scrollHeight };
    setShowLatest(distance > 120);
  }, []);
  const onWheel = useCallback(event => { if (event.deltaY < 0) { follow.current = false; expected.current = null; } }, []);
  return { scroll, content, onScroll, onWheel, showLatest, jumpToLatest };
}
