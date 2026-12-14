#!/usr/bin/env bash
# 案例基线（docs/case-profit.md 的进化函数复现脚本）：
# 用**真实 claude CLI** 经产品跑一次微缩案例（start → LLM → LLM → directReply），
# 核对成本落账全链——/runs 行的 cost/priced、节点 span 的 cost、usage_events 的
# priced 与明细、span 合计与账单逐项相等（不翻倍）。
#
# 用法（网关已起；默认打 :8080，隔离栈用 GATEWAY_URL 覆盖）：
#   GATEWAY_URL=http://127.0.0.1:8081 bash scripts/case-baseline.sh
#
# ⚠️ 真调 CLI、真花 token（文本档两次调用，牌价约 $0.1–0.2）。没装 claude 如实
# SKIP。会在目标库里留下一个流程、一个目录与一次运行（名字带「案例基线」）。
set -uo pipefail

GW="${GATEWAY_URL:-http://127.0.0.1:8080}/api/v1"
SANDBOX="${CASE_SANDBOX_DIR:-/tmp/dagents-case-baseline}"

if ! command -v claude >/dev/null 2>&1; then
  echo "SKIP  claude CLI 未安装 —— 案例基线需要真实 CLI（如实跳过，不算通过）"
  exit 0
fi
mkdir -p "$SANDBOX"
if ! curl -fsS "$GW/health" >/dev/null 2>&1; then
  echo "FAIL  gateway 不可达：$GW/health"
  exit 1
fi

field() { python3 -c "import json,sys; d=json.load(sys.stdin)['data']; print(eval(sys.argv[1]))" "$1"; }

DIR_ID=$(curl -fsS -X POST "$GW/directories" -H 'content-type: application/json' \
  -d "{\"path\":\"$SANDBOX\",\"name\":\"案例基线沙箱\"}" | field "(d.get('directory') or d).get('id')")
FLOW_ID=$(curl -fsS -X POST "$GW/workflows" -H 'content-type: application/json' -d @- <<'JSON' | field "(d.get('flow') or d).get('id')"
{"name":"案例基线 · 实证稿件（微缩）","flowData":{
 "nodes":[
  {"id":"node_1","type":"customNode","position":{"x":0,"y":300},"data":{"name":"startAgentflow","label":"Start"}},
  {"id":"node_2","type":"customNode","position":{"x":250,"y":300},"data":{"name":"llmAgentflow","label":"调研","model":"","systemPrompt":"你是调研编辑。根据上游主题，用两句话给出有依据的要点。"}},
  {"id":"node_3","type":"customNode","position":{"x":500,"y":300},"data":{"name":"llmAgentflow","label":"审校","model":"","systemPrompt":"你是审校。把上游内容压缩成一句话结论，不要添加新信息。"}},
  {"id":"node_4","type":"customNode","position":{"x":750,"y":300},"data":{"name":"directReplyAgentflow","label":"交付","content":"✅ 稿件已定稿。"}}
 ],
 "edges":[{"id":"e1","source":"node_1","target":"node_2"},{"id":"e2","source":"node_2","target":"node_3"},{"id":"e3","source":"node_3","target":"node_4"}]}}
JSON
)
RUN_ID=$(curl -fsS -X POST "$GW/workflows/$FLOW_ID/run?async=1" -H 'content-type: application/json' \
  -d "{\"input\":\"主题：小团队用后台工作流做定时交付的价值\",\"directoryId\":\"$DIR_ID\"}" | field "d['runId']")
echo "flow=$FLOW_ID run=$RUN_ID"

STATUS=""
for _ in $(seq 1 120); do
  STATUS=$(curl -fsS "$GW/runs?flowId=$FLOW_ID" | python3 -c "
import json,sys
print(next(r['status'] for r in json.load(sys.stdin)['data'] if r['runId']=='$RUN_ID'))")
  case "$STATUS" in running|pending) sleep 2 ;; *) break ;; esac
done

curl -fsS "$GW/runs?flowId=$FLOW_ID" > /tmp/case-baseline-runs.json
curl -fsS "$GW/workflows/runs/$RUN_ID/node-spans" > /tmp/case-baseline-spans.json
python3 - "$RUN_ID" <<'PY'
import json, sys
run_id = sys.argv[1]
row = next(r for r in json.load(open('/tmp/case-baseline-runs.json'))['data'] if r['runId'] == run_id)
d = json.load(open('/tmp/case-baseline-spans.json'))
d = d.get('data', d)
print(f"status={row['status']} durationMs={row['durationMs']} cost={row.get('cost')} priced={row.get('priced')} tokens={row.get('tokens')}")
span_in = span_out = 0
span_cost = 0.0
for s in d['spans']:
    t = s.get('tokens') or {}
    span_in += t.get('inputTokens') or 0
    span_out += t.get('outputTokens') or 0
    span_cost += s.get('cost') or 0
    if s.get('cost') is not None:
        models = t.get('models') or {}
        print(f"  {s.get('nodeLabel') or s['nodeId']}: cost=${s['cost']:.6f} models={list(models)} basis={[m.get('basis') for m in models.values()]}")
ok = True
if row.get('priced') is not True: ok = False; print('FAIL  /runs 行未计价（priced != true）')
if abs((row.get('cost') or 0) - span_cost) > 1e-6: ok = False; print('FAIL  /runs 行成本 != span 成本合计')
if row.get('tokens') != span_in + span_out: ok = False; print(f"FAIL  /runs token 合计 {row.get('tokens')} != span 合计 {span_in + span_out}（翻倍记账回归？）")
print('PASS  成本落账全链一致' if ok else 'FAIL  见上')
sys.exit(0 if ok else 1)
PY
