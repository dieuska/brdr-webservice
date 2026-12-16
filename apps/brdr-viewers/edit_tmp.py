p = "state/useBrdrState.ts"
s = open(p, encoding="utf-8").read()
pairs = [
('import { useEffect, useState } from "react";', 'import { useEffect, useRef, useState } from "react";'),
("""  const [predictionByStep, setPredictionByStep] = useState<Record<string, boolean>>({});""",
 """  const [predictionByStep, setPredictionByStep] = useState<Record<string, boolean>>({});
  const [evaluationByStep, setEvaluationByStep] = useState<Record<string, string | null>>({});
  // How long the last calculation took, shown in the panel's status line.
  const [lastDurationMs, setLastDurationMs] = useState<number | null>(null);
  // Only the newest request may update the state when calculations overlap.
  const requestCounterRef = useRef(0);"""),
("""    setPredictionScoreByStep(nextResponse.prediction_scores ?? {});
""", """    setPredictionScoreByStep(nextResponse.prediction_scores ?? {});
    setEvaluationByStep(nextResponse.evaluations ?? {});
"""),
("""  async function runCalculation(nextRequestBody: BrdrRequestBody) {
    setLoading(true);
    setError(null);
    try {
      const nextResponse = await loadBrdrResponse(nextRequestBody);
      setRequestBody(nextRequestBody);
      setInputGeometryBeforeApply(null);
      applyResponse(nextResponse);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }""", """  async function runCalculation(nextRequestBody: BrdrRequestBody) {
    const requestId = ++requestCounterRef.current;
    const startedAt = performance.now();
    setLoading(true);
    setError(null);
    try {
      const nextResponse = await loadBrdrResponse(nextRequestBody);
      if (requestId !== requestCounterRef.current) return;
      setRequestBody(nextRequestBody);
      setInputGeometryBeforeApply(null);
      applyResponse(nextResponse);
      setLastDurationMs(performance.now() - startedAt);
    } catch (err) {
      if (requestId !== requestCounterRef.current) return;
      setError(getErrorMessage(err));
    } finally {
      if (requestId === requestCounterRef.current) setLoading(false);
    }
  }"""),
("""      | "max_relevant_distance"
      | "processor",
    value: string | number
  ) {
    setRequestBody""", """      | "max_relevant_distance"
      | "relevant_distance_step"
      | "processor",
    value: string | number
  ) {
    setRequestBody"""),
("""      if (key === "max_relevant_distance") {
        next.params.max_relevant_distance = Number(value);
      } else {""", """      if (key === "max_relevant_distance" || key === "relevant_distance_step") {
        next.params[key] = Number(value);
      } else {"""),
("""    predictionScoreByStep,
    diffMetric,""", """    predictionScoreByStep,
    evaluationByStep,
    lastDurationMs,
    diffMetric,"""),
]
for a, b in pairs:
    assert s.count(a) == 1, a[:60]
    s = s.replace(a, b)
open(p, "w", encoding="utf-8").write(s)
print("ok")
