/**
 * Locomotive-class colour coding. PURELY presentational: the grid keeps the raw text ("WAP-7") in the row data, so
 * copy and every export still output plain text. All pairs are soft 100-level fills with 800-level text (contrast > 7:1).
 */
export interface BadgeStyle { bg: string; fg: string; border: string; }

const WHITE: BadgeStyle = { bg: '#FFFFFF', fg: '#1E293B', border: '#CBD5E1' };   // WAP-7
const GREEN: BadgeStyle = { bg: '#DCFCE7', fg: '#166534', border: '#86EFAC' };   // WAG-9
const SKY: BadgeStyle = { bg: '#E0F2FE', fg: '#075985', border: '#7DD3FC' };
const AMBER: BadgeStyle = { bg: '#FEF3C7', fg: '#92400E', border: '#FCD34D' };
const VIOLET: BadgeStyle = { bg: '#EDE9FE', fg: '#5B21B6', border: '#C4B5FD' };
const ROSE: BadgeStyle = { bg: '#FFE4E6', fg: '#9F1239', border: '#FDA4AF' };
const ORANGE: BadgeStyle = { bg: '#FFEDD5', fg: '#9A3412', border: '#FDBA74' };
const TEAL: BadgeStyle = { bg: '#CCFBF1', fg: '#115E59', border: '#5EEAD4' };
const INDIGO: BadgeStyle = { bg: '#E0E7FF', fg: '#3730A3', border: '#A5B4FC' };
const FUCHSIA: BadgeStyle = { bg: '#FAE8FF', fg: '#86198F', border: '#F0ABFC' };
const SLATE: BadgeStyle = { bg: '#E2E8F0', fg: '#1E293B', border: '#94A3B8' };

/** Keyed by letters+digits only, so "WAP-7", "WAP7" and "wap 7" are the same class. */
const KNOWN: Record<string, BadgeStyle> = {
  wap7: WHITE, wag9: GREEN,
  wap5: SKY, wap4: TEAL, wag12: AMBER, wag7: ORANGE, wdm3a: VIOLET, wdg4: ROSE, wdg3a: INDIGO, wdp4: FUCHSIA, wam4: SLATE
};
/** Other classes get a stable colour from this palette (white and green are reserved for WAP-7 / WAG-9). */
const FALLBACK: BadgeStyle[] = [SKY, AMBER, VIOLET, ROSE, ORANGE, TEAL, INDIGO, FUCHSIA, SLATE];

const NON_CLASS = new Set(['na', 'none', 'null', 'nil', 'unknown', 'blank', 'dummy']);

export const classKey = (value: unknown): string => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');

export function isClassColumnHeader(col?: { role?: string | null; label?: string } | null): boolean {
  if (!col) return false;
  if (col.role === 'class') return true;
  const label = String(col.label ?? '').normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
  return /^(?:(?:loco(?:motive)?|engine) )?(?:class|type|model|series)$/.test(label);
}

export function locoClassStyle(value: unknown): BadgeStyle | null {
  const key = classKey(value);
  if (!key || NON_CLASS.has(key)) return null;
  if (KNOWN[key]) return KNOWN[key];
  let h = 0; for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return FALLBACK[h % FALLBACK.length];
}
