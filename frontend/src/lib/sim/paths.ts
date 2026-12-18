/**
 * Immutable get/set helpers for editing nested `PhysicsModel` fields by a dotted path
 * ("gravity_m_s2", "bodies.1.vx0_m_s", "axis.angle_rad"). Pure data plumbing.
 */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function getNumber(obj: unknown, path: string, fallback = 0): number {
  const v = getPath(obj, path);
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function setPath<T>(obj: T, path: string, value: unknown): T {
  const parts = path.split(".");
  const apply = (cur: unknown, i: number): unknown => {
    const key = parts[i]!;
    const container: Record<string, unknown> | unknown[] = Array.isArray(cur)
      ? [...cur]
      : { ...((cur as Record<string, unknown>) ?? {}) };
    const k: string | number = Array.isArray(container) ? Number(key) : key;
    if (i === parts.length - 1) {
      (container as Record<string | number, unknown>)[k] = value;
    } else {
      (container as Record<string | number, unknown>)[k] = apply(
        (container as Record<string | number, unknown>)[k],
        i + 1
      );
    }
    return container;
  };
  return apply(obj, 0) as T;
}

export function setPaths<T>(obj: T, entries: [string, unknown][]): T {
  let next = obj;
  for (const [p, v] of entries) next = setPath(next, p, v);
  return next;
}

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
