/**
 * LIGHTWEIGHT HEURISTIC STUB ONLY — NOT a reliable ML toxicity detector.
 * Flags obvious placeholder/spam terms for triage hints without blocking posts.
 */
const HEURISTIC_TERMS = ['spam', 'scam', 'phishing', 'malware'] as const;

export interface ToxicityHeuristicResult {
  flagged: boolean;
  matchedTerms: string[];
  isHeuristicStub: true;
}

export function evaluateToxicityHeuristic(
  text: string | null | undefined,
): ToxicityHeuristicResult {
  if (!text) {
    return { flagged: false, matchedTerms: [], isHeuristicStub: true };
  }

  const normalized = text.toLowerCase();
  const matchedTerms = HEURISTIC_TERMS.filter((term) =>
    new RegExp(`\\b${term}\\b`, 'i').test(normalized),
  );

  return {
    flagged: matchedTerms.length > 0,
    matchedTerms,
    isHeuristicStub: true,
  };
}
