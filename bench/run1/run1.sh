#!/usr/bin/env bash
# Run 1: all 15 questions × 3 repeats, every system on the same model, the `hostile` fault profile,
# frozen captures, deterministic scoring, LLM judge and a hand-grade sample. Resumable: finished outputs are kept.
#
#   GATEWAY_TOKEN_FILE=~/secrets/bench.token JUDGE_API_KEY=... JUDGE_BASE_URL=https://openrouter.ai/api/v1 \
#   JUDGE_MODEL=<judge model> bash bench/run1/run1.sh
#
# Other systems (GPT Researcher, Open Deep Research, deep-research, STORM) run from their own checkouts with the
# same model and HTTPS_PROXY pointed at the fault proxy; put each one's Markdown reports in
# $OUT/<system>/<question_id>-r<repeat>.md and this script normalises and scores them with ours.
set -euo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd); OUT=${OUT:-$HERE/runs/run1}; SEED=${SEED:-7}; REPEATS=${REPEATS:-3}
: "${GATEWAY_TOKEN_FILE:?set GATEWAY_TOKEN_FILE}"
mkdir -p "$OUT"
cp "$HERE/questions.jsonl" "$OUT/questions.jsonl"
echo "== fault proxy (hostile, seed $SEED) must be running for the other systems:"
echo "   mitmdump -s $HERE/fault_addon.py --set bench_profile=hostile --set bench_seed=$SEED --set bench_exempt=<model host>,<search host>"
echo "== ours: 15 questions × $REPEATS"
python3 "$HERE/run_gateway.py" --gateway "${GATEWAY:-http://127.0.0.1:8788}" --token-file "$GATEWAY_TOKEN_FILE" --out "$OUT/ours" --repeat "$REPEATS"
python3 "$HERE/run_gateway.py" --out "$OUT/ours" --normalize
results=("$OUT/ours/results.jsonl")
for d in "$OUT"/*/; do
  s=$(basename "$d"); [ "$s" = ours ] && continue
  ls "$d"*.md >/dev/null 2>&1 || continue
  python3 "$HERE/adapters/normalize.py" --system "$s" --dir "$d" --out "$d/results.jsonl" && results+=("$d/results.jsonl")
done
echo "== frozen captures (one fetch per cited URL, independent of every system)"
python3 "$HERE/captures.py" --results "${results[@]}" --out "$OUT/captures.json" --resume
echo "== deterministic scores"
python3 "$HERE/scorer.py" --questions "$OUT/questions.jsonl" --results "${results[@]}" --captures "$OUT/captures.json" --md "$OUT/scores.md" > "$OUT/scores.json"
if [ -n "${JUDGE_API_KEY:-}" ]; then
  echo "== LLM judge (${JUDGE_MODEL:?set JUDGE_MODEL})"
  python3 "$HERE/judge.py" --questions "$OUT/questions.jsonl" --results "${results[@]}" --captures "$OUT/captures.json" \
    --base-url "${JUDGE_BASE_URL:?set JUDGE_BASE_URL}" --model "$JUDGE_MODEL" --out "$OUT/judged.jsonl" --md "$OUT/judge.md" > "$OUT/judge.json"
  [ -f "$OUT/hand-sample.csv" ] || python3 "$HERE/hand_grades.py" sample --judged "$OUT/judged.jsonl" --n 60 --seed "$SEED" --out "$OUT/hand-sample.csv"
  echo "   fill hand_verdict in $OUT/hand-sample.csv, then: python3 $HERE/hand_grades.py agree --judged $OUT/judged.jsonl --grades $OUT/hand-sample.csv --md $OUT/agreement.md"
else
  echo "== judge skipped (set JUDGE_API_KEY, JUDGE_BASE_URL, JUDGE_MODEL)"
fi
echo "done: $OUT/scores.md"
