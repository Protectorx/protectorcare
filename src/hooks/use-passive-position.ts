import { useEffect, useState } from "react";

/** Where the worker is, only if they've already allowed location (never prompts). */
export function usePassivePosition() {
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    let dead = false;
    const perms = (navigator as Navigator & { permissions?: Permissions }).permissions;
    if (!perms?.query || !("geolocation" in navigator)) return;
    perms.query({ name: "geolocation" as PermissionName }).then((st) => {
      if (st.state !== "granted" || dead) return;
      navigator.geolocation.getCurrentPosition((p) => { if (!dead) setPos({ lat: p.coords.latitude, lng: p.coords.longitude }); }, () => {}, { timeout: 8000 });
    }).catch(() => {});
    return () => { dead = true; };
  }, []);
  return pos;
}
