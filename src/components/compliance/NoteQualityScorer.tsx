import { useState, useRef, useCallback } from "react";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, CheckCircle2, Clock, Copy, Brain } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

interface NoteQualityResult {
  timeScore: "pass" | "warning" | "fail";
  duplicateScore: "pass" | "warning" | "fail";
  aiScore: number | null;
  aiLoading: boolean;
  overallPass: boolean;
  warnings: string[];
}

interface NoteQualityScorerProps {
  noteContent: string;
  previousNotes: string[];
  stepEnteredAt: number | null;
  tenantId: string | null;
  onResult?: (result: NoteQualityResult) => void;
}

/**
 * Jaccard similarity between two strings (word-level).
 */
function jaccardSimilarity(a: string, b: string): number {
  const setA = new Set(a.toLowerCase().split(/\s+/).filter(Boolean));
  const setB = new Set(b.toLowerCase().split(/\s+/).filter(Boolean));
  if (setA.size === 0 && setB.size === 0) return 0;
  const intersection = new Set([...setA].filter(x => setB.has(x)));
  const union = new Set([...setA, ...setB]);
  return intersection.size / union.size;
}

export function useNoteQualityScorer() {
  const stepTimestamps = useRef<Record<string, number>>({});
  const [aiScores, setAiScores] = useState<Record<number, number | null>>({});
  const [aiLoading, setAiLoading] = useState<Record<number, boolean>>({});

  const recordStepEntry = useCallback((stepName: string) => {
    if (!stepTimestamps.current[stepName]) {
      stepTimestamps.current[stepName] = Date.now();
    }
  }, []);

  const getTimeOnStep = useCallback((stepName: string): number | null => {
    const entered = stepTimestamps.current[stepName];
    if (!entered) return null;
    return Math.floor((Date.now() - entered) / 1000);
  }, []);

  const checkTimeScore = useCallback((stepName: string): "pass" | "warning" | "fail" => {
    const seconds = getTimeOnStep(stepName);
    if (seconds === null) return "warning";
    if (seconds < 30) return "fail";
    if (seconds < 60) return "warning";
    return "pass";
  }, [getTimeOnStep]);

  const checkDuplicateScore = useCallback((content: string, previousNotes: string[]): "pass" | "warning" | "fail" => {
    if (!content.trim() || previousNotes.length === 0) return "pass";
    const maxSim = Math.max(...previousNotes.map(prev => jaccardSimilarity(content, prev)));
    if (maxSim > 0.8) return "fail";
    if (maxSim > 0.6) return "warning";
    return "pass";
  }, []);

  const requestAiScore = useCallback(async (noteIndex: number, content: string) => {
    if (content.trim().length < 50) return;
    setAiLoading(prev => ({ ...prev, [noteIndex]: true }));
    try {
      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: {
          messages: [
            {
              role: "system",
              content: "You are a care note quality assessor. Score the following progress note from 0-100 based on: specificity, objectivity, professional language, actionable detail, and relevance to care delivery. Return ONLY a JSON object: {\"score\": <number>, \"feedback\": \"<brief feedback>\"}",
            },
            { role: "user", content },
          ],
        },
      });
      if (!error && data) {
        const text = typeof data === "string" ? data : JSON.stringify(data);
        const match = text.match(/\{[^}]*"score"\s*:\s*(\d+)[^}]*\}/);
        if (match) {
          const score = parseInt(match[1], 10);
          setAiScores(prev => ({ ...prev, [noteIndex]: Math.min(100, Math.max(0, score)) }));
        }
      }
    } catch {
      // AI scoring is optional — fail silently
    } finally {
      setAiLoading(prev => ({ ...prev, [noteIndex]: false }));
    }
  }, []);

  const getResult = useCallback(
    (noteIndex: number, content: string, previousNotes: string[], stepName: string): NoteQualityResult => {
      const timeScore = checkTimeScore(stepName);
      const duplicateScore = checkDuplicateScore(content, previousNotes);
      const aiScore = aiScores[noteIndex] ?? null;
      const loading = aiLoading[noteIndex] ?? false;
      const warnings: string[] = [];

      if (timeScore === "fail") warnings.push("Less than 30 seconds spent on documentation — review carefully");
      if (timeScore === "warning") warnings.push("Very brief time on documentation step");
      if (duplicateScore === "fail") warnings.push("Note is very similar to a previous entry (>80% match)");
      if (duplicateScore === "warning") warnings.push("Note has moderate similarity to a previous entry");
      if (aiScore !== null && aiScore < 40) warnings.push(`AI quality score: ${aiScore}/100 — consider improving detail`);

      const overallPass = timeScore !== "fail" && duplicateScore !== "fail" && (aiScore === null || aiScore >= 40);

      return { timeScore, duplicateScore, aiScore, aiLoading: loading, overallPass, warnings };
    },
    [checkTimeScore, checkDuplicateScore, aiScores, aiLoading]
  );

  return { recordStepEntry, getTimeOnStep, requestAiScore, getResult };
}

/**
 * Inline quality indicator badges for a single note.
 */
export function NoteQualityIndicator({ result }: { result: NoteQualityResult }) {
  if (result.warnings.length === 0 && result.overallPass) {
    return (
      <div className="flex items-center gap-1 text-xs text-primary">
        <CheckCircle2 className="h-3 w-3" /> Quality OK
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {result.timeScore !== "pass" && (
        <div className="flex items-center gap-1 text-xs text-destructive">
          <Clock className="h-3 w-3" />
          {result.timeScore === "fail" ? "⚠ Very fast entry" : "Brief time on step"}
        </div>
      )}
      {result.duplicateScore !== "pass" && (
        <div className="flex items-center gap-1 text-xs text-destructive">
          <Copy className="h-3 w-3" />
          {result.duplicateScore === "fail" ? "⚠ Duplicate detected" : "Similar to previous note"}
        </div>
      )}
      {result.aiScore !== null && result.aiScore < 40 && (
        <div className="flex items-center gap-1 text-xs text-destructive">
          <Brain className="h-3 w-3" /> AI score: {result.aiScore}/100
        </div>
      )}
      {result.aiLoading && (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Brain className="h-3 w-3 animate-pulse" /> Scoring…
        </div>
      )}
    </div>
  );
}
