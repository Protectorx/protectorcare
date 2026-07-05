import { useState, useRef, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

interface VoiceNoteResult {
  originalText: string;
  originalLanguage: string;
  translatedText: string | null;
  wasTranslated: boolean;
}

/**
 * Hook for speech-to-text with auto-translation.
 * Uses Web Speech API for recognition + the speech-translate edge function for translation.
 */
export function useSpeechToText() {
  const { user, tenant } = useAuth();
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [result, setResult] = useState<VoiceNoteResult | null>(null);
  const recognitionRef = useRef<any>(null);
  const transcriptRef = useRef("");

  const startRecording = useCallback(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      toast.error("Speech recognition not supported in this browser");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    // Don't force language — let it auto-detect
    recognition.lang = "";

    transcriptRef.current = "";

    recognition.onresult = (event: any) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      transcriptRef.current = transcript;
    };

    recognition.onerror = (event: any) => {
      console.error("Speech recognition error:", event.error);
      if (event.error !== "no-speech") {
        toast.error(`Voice recognition error: ${event.error}`);
      }
      setIsRecording(false);
    };

    recognition.onend = () => {
      setIsRecording(false);
    };

    recognitionRef.current = recognition;
    recognition.start();
    setIsRecording(true);
    toast.info("🎙️ Recording... Speak now");
  }, []);

  const stopRecording = useCallback(async (
    clientId?: string,
    shiftId?: string
  ): Promise<VoiceNoteResult | null> => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
    }
    setIsRecording(false);

    const text = transcriptRef.current.trim();
    if (!text) {
      toast.error("No speech detected");
      return null;
    }

    setIsProcessing(true);

    try {
      // Create voice note record
      let voiceNoteId: string | null = null;
      if (tenant?.id && user?.id) {
        const { data } = await dbUntyped
          .from("voice_notes")
          .insert({
            tenant_id: tenant.id,
            user_id: user.id,
            client_id: clientId || null,
            shift_id: shiftId || null,
            original_text: text,
            status: "processing",
          })
          .select("id")
          .single();
        voiceNoteId = data?.id;
      }

      // Send to translation edge function
      const { data, error } = await supabase.functions.invoke("speech-translate", {
        body: {
          text,
          tenant_id: tenant?.id,
          voice_note_id: voiceNoteId,
          client_id: clientId,
          shift_id: shiftId,
        },
      });
      const voiceResult: VoiceNoteResult = {
        originalText: data.original_text,
        originalLanguage: data.original_language,
        translatedText: data.translated_text,
        wasTranslated: data.was_translated,
      };

      setResult(voiceResult);
      if (voiceResult.wasTranslated) {
        toast.success(`Translated from ${voiceResult.originalLanguage} to English`);
      }

      return voiceResult;
    } catch (err) {
      console.error("Speech processing error:", err);
      toast.error("Failed to process voice note");
      return null;
    } finally {
      setIsProcessing(false);
    }
  }, [tenant?.id, user?.id]);

  return {
    isRecording,
    isProcessing,
    result,
    startRecording,
    stopRecording,
    clearResult: () => setResult(null),
  };
}
