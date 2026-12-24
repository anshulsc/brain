/**
 * What the Mac widgets draw. They run on their own, without Brain open, so the snapshot
 * carries a few days ahead. native/widgets/Store.swift decodes the same shape.
 */
export interface WidgetTint {
  /** A life area, or null for an event from Google or Apple. */
  area: string | null;
  /** That calendar's own colour, `#rrggbb`. */
  color: string | null;
}

export interface WidgetItem extends WidgetTint {
  title: string;
  /** Whole-second UTC times, both null for something that lasts all day. */
  start: string | null;
  end: string | null;
}

export interface WidgetHabit {
  title: string;
  area: string | null;
  done: boolean;
  /** Seven days ending with this one. Null on a day the habit was not due. */
  week: (boolean | null)[];
  streak: number;
}

export interface WidgetDay {
  /** Local date, `yyyy-MM-dd`. */
  date: string;
  items: WidgetItem[];
  habits: WidgetHabit[];
}

/** One life area of the garden. Its trunk stands at 0,0 and grows into negative y. */
export interface WidgetTree {
  area: string;
  total: number;
  /** Notes added in the last seven days. */
  fresh: number;
  /** Seven numbers a branch: from x and y, control x and y, to x and y, width. */
  wood: number[];
  /** Four numbers a note: x, y, radius, and 1 when it is fresh. */
  fruit: number[];
}

export interface WidgetSnapshot {
  days: WidgetDay[];
  /** Days with something on them, from the start of the month. At most three colours each. */
  marks: { date: string; tints: WidgetTint[] }[];
  garden: WidgetTree[];
  cards: { title: string; summary: string }[];
  /** Captures waiting to be sorted. */
  inbox: number;
}

export interface WidgetsBridge {
  /** Null clears the widgets, for signing out. */
  publish(snapshot: WidgetSnapshot | null): Promise<void>;
}

export const WIDGETS_CHANNEL = 'brain:widgets:publish';
