/**
 * A ring menu for adding a node where the pointer is. It opens on the groups (Start here, Get map
 * data…); picking one turns the ring into that group's nodes. With eight or fewer nodes in all it
 * shows them straight away. The middle shows the name of what's pointed at, and goes back to the
 * groups when clicked.
 *
 * Keys: arrows move around the ring, Enter picks, Backspace goes back, Escape closes.
 * `groups` is a list of {key, label, color, types: [[type, def]]}; `onPick(type)` adds one.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';

const RING = 92;   // distance from the middle to each item's centre
const ITEM = 44;   // an item's size
const SIZE = 2 * RING + ITEM + 20;

export default function RadialMenu({ x, y, groups, onPick, onClose, title = 'Add a node' }) {
  const flat = groups.reduce((n, g) => n + g.types.length, 0) <= 8;
  const [group, setGroup] = useState(flat ? 'all' : null);
  const [active, setActive] = useState(null);
  const ref = useRef(null);

  const items =
    group === 'all'
      ? groups.flatMap((g) => g.types.map(([type, def]) => ({ key: type, label: def.label, sub: g.label, icon: def.icon, color: g.color, pick: () => onPick(type) })))
      : group
        ? (() => {
            const g = groups.find((gr) => gr.key === group);
            return g.types.map(([type, def]) => ({ key: type, label: def.label, sub: g.label, icon: def.icon, color: g.color, pick: () => onPick(type) }));
          })()
        : groups.map((g) => ({
            key: g.key,
            label: g.label,
            sub: `${g.types.length} node${g.types.length === 1 ? '' : 's'}`,
            icon: g.types[0][1].icon,
            color: g.color,
            pick: () => setGroup(g.key),
          }));

  // The first item has the focus, so the keys work at once
  useLayoutEffect(() => {
    ref.current?.querySelector('.gf-radial__item')?.focus();
    setActive(null);
  }, [group]);

  const back = () => (group && !flat ? setGroup(null) : onClose());
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        back();
      } else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const all = [...ref.current.querySelectorAll('.gf-radial__item')];
        const i = all.indexOf(document.activeElement);
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        all[(i + step + all.length) % all.length]?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Kept inside the window
  const left = Math.min(Math.max(x, SIZE / 2 + 8), window.innerWidth - SIZE / 2 - 8);
  const top = Math.min(Math.max(y, SIZE / 2 + 8), window.innerHeight - SIZE / 2 - 8);
  const shown = active ?? (group && group !== 'all' ? { label: groups.find((g) => g.key === group).label, sub: 'Back to groups' } : { label: title, sub: group ? null : 'Pick a group' });

  return (
    <div
      className="gf-radial-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div ref={ref} className="gf-radial" style={{ left, top, width: SIZE, height: SIZE }} role="menu" aria-label={title}>
        <button
          type="button"
          className="gf-radial__middle"
          onClick={back}
          tabIndex={-1}
          aria-label={group && !flat ? 'Back to groups' : 'Close'}
        >
          <span className="gf-radial__name">{shown.label}</span>
          {shown.sub && <span className="gf-radial__sub">{shown.sub}</span>}
        </button>
        {items.map((item, i) => {
          const angle = (i / items.length) * 2 * Math.PI - Math.PI / 2;
          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="gf-radial__item"
              style={{
                left: SIZE / 2 + RING * Math.cos(angle) - ITEM / 2,
                top: SIZE / 2 + RING * Math.sin(angle) - ITEM / 2,
                '--accent': item.color,
                '--i': i,
              }}
              onClick={item.pick}
              onMouseEnter={() => setActive(item)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(item)}
              aria-label={`${item.label}, ${item.sub}`}
            >
              <Icon name={item.icon} size={18} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
