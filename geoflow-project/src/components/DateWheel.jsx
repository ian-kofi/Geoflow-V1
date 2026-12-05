/**
 * A date picked with three scrolling wheels (day, month, year), like a phone's date picker. The
 * middle row is the chosen value. Scroll or drag a wheel, click a row, or use the arrow keys
 * (Page Up and Page Down jump further, Home and End go to the ends).
 *
 * `value` and `onChange` use 'YYYY-MM-DD', like an ordinary date input. `min` and `max` (same form,
 * optional) keep the date within a range: rows past them are dimmed, and picking one stops at the limit.
 */
import { useEffect, useRef } from 'react';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const ROW = 28; // height of one row, as in index.css
const FIRST_YEAR = 1984; // Landsat 5, the oldest imagery GeoFlow reads

const pad = (n) => String(n).padStart(2, '0');
const daysIn = (year, month) => new Date(year, month + 1, 0).getDate();

/** The value as {year, month (0 to 11), day}, or today if it's empty or unreadable. */
function parse(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  const now = new Date();
  if (!m) return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
  return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) };
}

/** One wheel: a list that snaps to rows, with the chosen row in the middle band. */
function Wheel({ items, index, onPick, label, className, isOut }) {
  const ref = useRef(null);
  const settle = useRef(null);

  // Show the chosen row in the middle. The first time it jumps there; after that it glides,
  // unless reduced motion is asked for. A glide is marked so its scrolling isn't read as a pick.
  const shown = useRef(false);
  const gliding = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || Math.round(el.scrollTop / ROW) === index) return;
    const glide = shown.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    gliding.current = glide;
    el.scrollTo({ top: index * ROW, behavior: glide ? 'smooth' : 'instant' });
  }, [index]);
  useEffect(() => {
    shown.current = true;
  }, []);

  // When the user stops scrolling, the row in the middle becomes the value
  const onScroll = () => {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const i = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / ROW)));
      if (gliding.current || i === index) {
        gliding.current = false;
        if (i !== index) el.scrollTo({ top: index * ROW, behavior: 'instant' });
        return;
      }
      onPick(i);
    }, 110);
  };
  useEffect(() => () => clearTimeout(settle.current), []);

  const onKeyDown = (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 }[e.key];
    let next = step != null ? index + step : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
    if (next == null) return;
    e.preventDefault();
    next = Math.max(0, Math.min(items.length - 1, next));
    if (next !== index) onPick(next);
  };

  return (
    <div className={`gf-wheel__cell ${className ?? ''}`}>
      <span className="gf-wheel__band" aria-hidden="true" />
      <div
        ref={ref}
        className="gf-wheel__col nodrag nowheel"
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        tabIndex={0}
        role="spinbutton"
        aria-label={label}
        aria-valuenow={index + 1}
        aria-valuemin={1}
        aria-valuemax={items.length}
        aria-valuetext={String(items[index])}
      >
        {items.map((item, i) => (
          <div
            key={item}
            className={`gf-wheel__item ${i === index ? 'is-chosen' : ''} ${isOut(i) ? 'is-out' : ''}`}
            style={{ '--away': Math.min(Math.abs(i - index), 2) }}
            onClick={() => onPick(i)}
            aria-hidden="true"
          >
            {item}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function DateWheel({ id, value, onChange, label = 'Date', min, max, firstYear = FIRST_YEAR }) {
  const { year, month, day } = parse(value);
  const lastYear = Math.max(new Date().getFullYear(), year);
  const first = Math.min(firstYear, year);
  const years = Array.from({ length: lastYear - first + 1 }, (_, i) => first + i);
  const days = Array.from({ length: daysIn(year, month) }, (_, i) => i + 1);
  const low = /^\d{4}-\d{2}-\d{2}$/.test(min ?? '') ? min : null;
  const high = /^\d{4}-\d{2}-\d{2}$/.test(max ?? '') ? max : null;

  // A day past the end of the new month moves back to its last day (31 May to June gives 30 June)
  const dateOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(Math.min(d, daysIn(y, m)))}`;
  const out = (date) => (low && date < low) || (high && date > high);
  // A date past a limit stops at the limit
  const set = (y, m, d) => {
    const date = dateOf(y, m, d);
    onChange(low && date < low ? low : high && date > high ? high : date);
  };

  return (
    <div id={id} className="gf-wheel" role="group" aria-label={label}>
      <Wheel
        className="gf-wheel__col--day"
        items={days}
        index={Math.min(day, days.length) - 1}
        onPick={(i) => set(year, month, i + 1)}
        isOut={(i) => out(dateOf(year, month, i + 1))}
        label={`${label}: day`}
      />
      <Wheel
        className="gf-wheel__col--month"
        items={MONTHS}
        index={month}
        onPick={(i) => set(year, i, day)}
        isOut={(i) => out(dateOf(year, i, day))}
        label={`${label}: month`}
      />
      <Wheel
        className="gf-wheel__col--year"
        items={years}
        index={Math.max(0, years.indexOf(year))}
        onPick={(i) => set(years[i], month, day)}
        isOut={(i) => out(dateOf(years[i], month, day))}
        label={`${label}: year`}
      />
    </div>
  );
}

/**
 * A date to compare a date column with: the wheel for the day, and an optional time. Saved as
 * "2026-12-05", or "2026-12-05 14:30" with a time. Without a time it means the whole day.
 */
export function DateTimeValue({ id, value, onChange, label = 'Date' }) {
  const text = String(value ?? '');
  const date = /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
  const time = /\d{2}:\d{2}/.exec(text.slice(10))?.[0] ?? '';
  const today = new Date().toISOString().slice(0, 10);
  // A value that isn't a date yet (the column was just picked) starts at today
  useEffect(() => {
    if (!date) onChange(today);
  }, [date]); // eslint-disable-line react-hooks/exhaustive-deps
  const join = (d, t) => (t ? `${d} ${t}` : d);
  return (
    <div className="gf-datetime">
      <DateWheel id={id} value={date || today} onChange={(d) => onChange(join(d, time))} label={label} firstYear={1900} />
      <label className="gf-datetime__time">
        <span>Time</span>
        <input className="gf-input" type="time" value={time} onChange={(e) => onChange(join(date || today, e.target.value))} aria-label={`${label}: time`} />
      </label>
      <p className="gf-hint">{time ? 'Compared to the minute. Clear the time to use the whole day.' : 'No time: the whole day.'}</p>
    </div>
  );
}
