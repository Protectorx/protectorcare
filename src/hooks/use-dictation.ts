// On-device dictation (Web Speech API) for the mobile worker app. Nothing leaves the phone except
// through the browser's own speech service; no account needed, so it works with the PIN session.
import { useCallback, useRef, useState } from "react";

type Recognition = {
  continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null;
  start: () => void; stop: () => void;
};

function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function useDictation() {
  const [listening, setListening] = useState(false);
  const ref = useRef<Recognition | null>(null);
  const Ctor = recognitionCtor();

  const start = useCallback((onText: (text: string) => void, lang = "en-AU") => {
    if (!Ctor) return;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = false;
    r.lang = lang;
    r.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const text = last?.[0]?.transcript?.trim();
      if (text) onText(text);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    ref.current = r;
    r.start();
    setListening(true);
  }, [Ctor]);

  const stop = useCallback(() => { ref.current?.stop(); setListening(false); }, []);

  return { supported: !!Ctor, listening, start, stop };
}
