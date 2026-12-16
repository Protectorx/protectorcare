import { createContext, useContext, useEffect, useState, ReactNode, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { rememberWorker } from "@/lib/worker-auth";

const STORAGE_KEY = "pc_worker_session";

export interface StoredWorkerSession {
  token: string;
  employee_id: string;
  expires_at: string;
}

interface WorkerSessionContextValue {
  session: StoredWorkerSession | null;
  tenantId: string | null;
  loading: boolean;
  setSession: (s: StoredWorkerSession) => void;
  signOut: () => void;
  refresh: () => Promise<void>;
}

const Ctx = createContext<WorkerSessionContextValue | null>(null);

function readStored(): StoredWorkerSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredWorkerSession;
    if (!parsed?.token || new Date(parsed.expires_at).getTime() <= Date.now()) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }
}

export function WorkerSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<StoredWorkerSession | null>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const validate = useCallback(async (s: StoredWorkerSession) => {
    const { data, error } = await supabase.rpc("worker_mobile_validate_session", {
      _session_token: s.token,
    });
    const row = Array.isArray(data) ? data[0] : null;
    if (error || !row) {
      localStorage.removeItem(STORAGE_KEY);
      setSessionState(null);
      setTenantId(null);
      return;
    }
    // the worker this phone signs in as, for PIN sign-ins after sign-out (kept when the session ends)
    rememberWorker(row.employee_id);
    setSessionState(s);
    setTenantId(row.tenant_id);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    const s = readStored();
    if (s) await validate(s);
    else {
      setSessionState(null);
      setTenantId(null);
    }
    setLoading(false);
  }, [validate]);

  useEffect(() => { refresh(); }, [refresh]);

  const setSession = useCallback((s: StoredWorkerSession) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    setSessionState(s);
    validate(s);
  }, [validate]);

  const signOut = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setSessionState(null);
    setTenantId(null);
  }, []);

  return (
    <Ctx.Provider value={{ session, tenantId, loading, setSession, signOut, refresh }}>
      {children}
    </Ctx.Provider>
  );
}

export function useWorkerSession() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useWorkerSession must be inside WorkerSessionProvider");
  return ctx;
}
