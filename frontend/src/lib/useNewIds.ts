import { useEffect, useRef, useState } from "react";

/** Ids that appeared AFTER the first load of a list. The first non-empty result only seeds the "already seen" set, so opening the page never
 *  shakes anything; a later poll that returns the same ids changes nothing, so a refresh never restarts the animation. An id stays "new" for `ms`. */
export function useNewIds(ids: string[] | undefined, ms = 1200): Set<string> {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const key = ids ? ids.join("\u0000") : null;
  useEffect(() => {
    if (!ids) return;
    if (seen.current === null) { seen.current = new Set(ids); return; }
    const added = ids.filter((i) => !seen.current!.has(i));
    if (!added.length) return;
    added.forEach((i) => seen.current!.add(i));
    setFresh((p) => new Set([...p, ...added]));
    setTimeout(() => setFresh((p) => { const n = new Set(p); added.forEach((i) => n.delete(i)); return n; }), ms);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the joined ids: a new array with the same ids must not re-run this
  }, [key]);
  return fresh;
}
