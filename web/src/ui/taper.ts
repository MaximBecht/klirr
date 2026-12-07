// Knob tapers: map a parameter value to a knob position in [0, 1] and back.

/** What a knob needs to know of a parameter: an engine's (`ParamSpec`) or a node's. */
export interface Range {
  min: number;
  max: number;
  default: number;
  stepped: boolean;
}

export type Taper = 'linear' | 'log';

export function toPosition(sp: Range, value: number, taper: Taper = 'linear'): number {
  const v = Math.min(sp.max, Math.max(sp.min, value));
  const t =
    taper === 'log' && sp.min > 0
      ? Math.log(v / sp.min) / Math.log(sp.max / sp.min)
      : (v - sp.min) / (sp.max - sp.min);
  return Math.min(1, Math.max(0, t));
}

export function fromPosition(sp: Range, position: number, taper: Taper = 'linear'): number {
  const t = Math.min(1, Math.max(0, position));
  const v =
    taper === 'log' && sp.min > 0
      ? sp.min * Math.pow(sp.max / sp.min, t)
      : sp.min + t * (sp.max - sp.min);
  return sp.stepped ? Math.round(v) : v;
}
