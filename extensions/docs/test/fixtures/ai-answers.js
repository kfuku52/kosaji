// Deterministic fixture for both the browser and the DOM harness. It has no
// dependency on a real AI account, network, API key or personal document.
export function exampleAIReply(input) {
  const { sources, mode } = input;
  const all = kind => sources.filter(s => s.kind === kind);
  const first = kind => all(kind)[0]?.id;
  const paragraph = first("paragraph");
  const rows = [];
  if (mode === "chat") rows.push({ source: paragraph, evidence: first("paper"), reason: "See the introduction." });
  if (mode === "verify") {
    for (const p of all("paragraph")) {
      for (const id of p.links) {
        const e = all("abstract").find(s => s.links[0] === id);
        rows.push({ source: p.id, claim: "identified a pattern in Fig. 1", evidence: e?.id ?? id, ...(e ? { quote: e.text } : {}),
          verdict: "supports", reason: "Compare the supplied abstract." });
      }
    }
  }
  if (mode === "recommend") rows.push({ source: paragraph, evidence: first("candidate") ?? first("paper"), reason: "Related work." });
  if (mode === "figures") rows.push({ source: paragraph, evidence: first("caption"), reason: "Compare the panel labels." });
  if (mode === "rewrite") rows.push({ source: first("editable"), suggestion: "Revised " + all("editable")[0].text, reason: "A shorter introduction." });
  if (mode === "review") rows.push({ source: paragraph, severity: "major", role: "methods", reason: "Describe the method." });
  if (mode === "matrix") {
    for (const p of all("paper")) rows.push({ source: p.id, organism: "Sample", methods: "Methods", finding: "Example finding",
      relation: "Background", reason: "Based on the abstract." });
  }
  if (mode === "response") {
    for (const c of all("comment")) rows.push({ source: c.id, evidence: paragraph, reply: "We clarified this point.",
      reason: "Address the remaining question.", status: "partial" });
  }
  return { answer: "Fixture response <b>" + mode + "</b>", rows };
}
