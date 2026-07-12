# AI interaction log

This project was built in a pair-programming session with Claude Code (Anthropic),
as required by the assessment. The full conversation transcript is in this directory:

- `session.txt` — complete exported chat session (planning, decisions, iterations,
  course corrections)

Highlights of how the collaboration was directed:

- **Use-case selection**: I asked for multiple candidate ideas matched against the role
  description and the reviewer's own public projects, then picked the DLQ control plane
  and set constraints (all-TypeScript, HL7 demo domain from my healthcare background,
  local-first with compose + kind).
- **Design decisions I made**: payload-agnostic platform with one preview seam; journal
  keyed on (job, message, action); worker as a separate killable process; real SQS
  RedrivePolicy rather than simulated dead-lettering; explicit non-goals.
- **Verification discipline**: every phase was exercised live before its commit (the
  SIGKILL-mid-job resume was demonstrated on a real stack twice, then encoded as the
  CI e2e test).
