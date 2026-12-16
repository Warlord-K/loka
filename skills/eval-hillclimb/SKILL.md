---
name: eval-hillclimb
description: Build a real-data binary eval and hillclimb prompts, skills, agents, classifiers, or model cost and latency on any coding CLI using Loka Persistent Reasoning with train/test overfit and noise-band guardrails.
---
# Eval and hillclimb

Tune prompts, skills, agents, classifiers, or model cost and latency without fooling yourself. This workflow works across every coding CLI in Loka (Claude, omp, Codex, Cursor, OpenCode) in two phases: `build-eval` first, then `hillclimb`.

Never use interactive CLI pause tools like `AskUserQuestion`. Use Loka's `ask` action (with `clarify_request: true` before big work) and `show_ui` cards in the main conversation, or record missing owner decisions cleanly.

## Phase 1: `build-eval`

1. **Interview scope first.** Before writing code, apply your owner's Before big work preference to pin down: the exact target (prompt, skill, agent, classifier, or workflow), top real failure modes, the primary metric, any latency or cost target, and where real input examples live.
2. **Write a tiny repo-local eval script.** Do not force an external eval framework. Add a small, self-contained script in the repository (Python, Node, Rust, or shell) that runs the target on a JSONL dataset, applies deterministic and binary checks, and prints machine-readable JSON with `train_score`, `test_score`, per-check pass rates, latency, and cost.
3. **Sign-off gate 1: real messy inputs and split.** Sample real, messy inputs (actual transcripts, tickets, bug reports, or production logs with all PII and secrets stripped), never clean synthetic prompts. Split them into a **train** set (for error diagnosis) and a **held-out test** set (scored every round, never read case-by-case during tuning). Show representative rows and split counts with `show_ui` (`Table`) and require explicit owner approval via `ask` before running the eval.
4. **Sign-off gate 2: specific binary yes/no grader checks.** Write concrete yes/no checks (for example: "JSON parses and matches schema", "mentions root cause file path", "refuses unauthenticated action"). Never use vague rubrics ("is helpful") or 1-5 rating scales that reward verbosity. Show every check and pass rule with `show_ui` (`Table`) and require explicit owner approval via `ask` before running the baseline.
5. **Measure the 5x baseline noise band.** Run the unchanged baseline **5 times** on the approved dataset. Record the run-to-run spread (`noise_band = max_score - min_score`). Any later edit whose held-out test delta does not exceed `noise_band` is noise and must be reverted.
6. **Save the baseline page.** Call `write_report` with a visual baseline summary: open with a fenced `ui` block containing `Metric` cards (train score, held-out test score, 5x noise band, baseline cost/latency), a `Chart` of the 5 baseline passes, and a `Table` of per-check pass rates. Reply with `report:<id>` alone on a line so your owner opens it in one click.

## Phase 2: `hillclimb`

1. **Run inside Loka Persistent Reasoning.** Start the tuning task with `persistent: true`, `verify_command` (running the eval script and verifying format/constraints), `target_score`, `min_attempts`, `max_attempts`, and an optional `escalation_chain` across CLIs or models.
2. **Pause at 0 AI tokens during slow evals.** When an eval pass takes minutes, launch it and call `wait_for_condition` instead of sleeping in a shell loop. Loka pauses the deadline clock at 0 AI tokens and resumes the task automatically when the run finishes.
3. **One isolated patch per round.** Change one hypothesis at a time and commit it (or record its `git_sha`) so reverting is clean. Score **both** train and held-out test every round, and inspect **train failures only** to plan the next change. Never read individual held-out test cases while iterating.
4. **Record every round in `reasoning_checkpoint`.** Pass `train_score`, `test_score`, `noise_band`, and (for cost or latency tuning) `quality_floor`, along with `hypothesis`, `approach`, `outcome`, `git_sha`, `dead_ends`, `key_learning`, and `next_plan`. Loka's Reasoning Ledger computes a deterministic verdict (`improved`, `within_noise`, `overfit`, or `below_floor`) and keeps `best_git_sha` pinned to genuine held-out improvements.
5. **Enforce revert and stall rules.**
   - **`within_noise`**: if held-out test gain over best is `<= noise_band`, revert immediately back to `best_git_sha` and add the idea to `dead_ends`.
   - **`overfit`**: if train improves over best train while held-out test stays flat or drops, auto-revert immediately back to `best_git_sha` and record why the edit overfit.
   - **`below_floor`**: if `test_score < quality_floor`, revert immediately before trying another cost or latency cut.
   - **Stall-bucketing (2-3 flat rounds)**: after 2 to 3 rounds without a held-out test improvement, stop making small edits. Read remaining **train** failures only, bucket them by root cause, and switch to a materially different approach (or let `escalation_chain` hand off to another model).
6. **Cost and latency hillclimbing order.**
   - Set an explicit `quality_floor` before changing models or reasoning effort.
   - Audit prompt-cache hit rates first with `world_usage` (look for unstable prefixes, uncached tool schemas, or bloated dynamic blocks) and trim dated or duplicated prompt cruft before downgrading models.
   - Sweep model and reasoning effort combinations only while holding `test_score >= quality_floor`.
   - **Claude prompt-cache warning:** changing top-level `effort` mid-conversation busts Claude's Messages API prompt cache and re-bills the full prefix. Prefer a fixed per-agent default effort or per-session effort rather than toggling effort turn by turn.
7. **Publish the final eval page.** Update the baseline page via `update_report` (or write one with `write_report`) showing before/after `Metric` cards, a round-by-round train vs test `Chart`, and a `Table` of kept and reverted commits with their verdicts, cost, and latency. Include `report:<id>` on its own line in your final summary.
