#!/usr/bin/env bash
# 案例一期（docs/case-profit.md 的进化函数：每改一处都用同一份选题再跑一期，看账本上的
# 每份成本）：在目标网关上实例化案例模板 → 起一期真实 CLI 运行 → 等终态 → 出每期总账 /
# 分阶段成本 / 案例账本。全部走网关 API，不需要直连数据库。
#
# 用法（网关已起；缺省打 :8080 = 开发库 dagents，隔离栈用 GATEWAY_URL 覆盖）：
#   bash scripts/case-issue.sh instantiate [流程名]     # 从内置模板建流程，打印 flowId
#   bash scripts/case-issue.sh run <flowId> [选题…]       # 起一期（不给选题 = 流程自带的示例），打印 runId
#   bash scripts/case-issue.sh wait <flowId> <runId>    # 每 15 秒轮询到终态，打印 /runs 行
#   bash scripts/case-issue.sh report <flowId>          # 该流程全部正式运行的账
#
# ⚠️ run 真调 CLI、真花 token：一期牌价 $2–10、十几到二十几分钟（各阶段耗时有波动）。
# 会在目标库里留下一个流程、一个目录与每次一列运行。数字口径见 docs/case-profit.md。
set -euo pipefail

GW="${GATEWAY_URL:-http://127.0.0.1:8080}/api/v1"
TEMPLATE="case-weekly-deliverable"
SANDBOX="${CASE_SANDBOX_DIR:-/tmp/dagents-case-issue}"

api() {
  # 非 2xx 把状态码和响应体写到 stderr、以非零退出——起跑被运行门拒绝时要看得出是哪条门
  local out status
  out=$(curl -sS -m 30 -w $'\n%{http_code}' -H 'content-type: application/json' "$@") || return 1
  status=${out##*$'\n'}
  out=${out%$'\n'*}
  if [ "$status" -ge 400 ]; then
    echo "FAIL  HTTP $status — $*" >&2
    printf '%s\n' "$out" | head -c 600 >&2
    echo >&2
    return 1
  fi
  printf '%s' "$out"
}
# 从 stdin 的 JSON 里取一个值：`pick "d['data']['flowId']"`；其余参数在表达式里是 sys.argv[2]…
pick() { python3 -c "
import json, sys
raw = sys.stdin.read()
if not raw.strip():
    sys.exit(1)
d = json.loads(raw)
print(eval(sys.argv[1]))" "$@"; }
# 把 shell 位置参数按键名、值交替打包成 JSON 对象：`json_object flow_name 名字`
json_object() { python3 -c "
import json, sys
print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2])), ensure_ascii=False))" "$@"; }

if ! curl -fsS -m 5 "${GW%/api/v1}/health" >/dev/null 2>&1; then
  echo "FAIL  gateway 不可达：${GW%/api/v1}/health" >&2
  exit 1
fi

cmd="${1:-}"; shift || true
case "$cmd" in
  instantiate)
    NAME="${1:-案例 · 实证稿件周更}"
    api -X POST "$GW/flow-templates/builtin/$TEMPLATE/instantiate" \
      -d "$(json_object flow_name "$NAME")" | pick "d['data']['flowId']"
    ;;

  run)
    # 第二个参数起是本期选题；不给就用流程起点自带的 inputExample（同一份选题便于对比）。
    # 并行起多期时给每期一个 CASE_SANDBOX_DIR，别让几个 CLI 挤同一个工作目录。
    FLOW_ID="${1:?用法: run <flowId> [选题…]}"; shift || true
    mkdir -p "$SANDBOX"
    DIR_ID=$(api "$GW/directories" \
      | pick "next((x['id'] for x in d['data']['items'] if x.get('path') == sys.argv[2]), '')" "$SANDBOX")
    if [ -z "$DIR_ID" ]; then
      DIR_ID=$(api -X POST "$GW/directories" -d "$(json_object path "$SANDBOX" name 案例沙箱)" \
        | pick "(d['data'].get('directory') or d['data'])['id']")
    fi
    if [ "$#" -gt 0 ]; then
      INPUT="$*"
    else
      INPUT=$(api "$GW/workflows/$FLOW_ID" \
        | pick "d['data']['flow']['flowData']['nodes'][0]['data']['inputExample']")
    fi
    api -X POST "$GW/workflows/$FLOW_ID/run?async=1" \
      -d "$(json_object input "$INPUT" directoryId "$DIR_ID")" | pick "d['data']['runId']"
    ;;

  wait)
    FLOW_ID="${1:?用法: wait <flowId> <runId>}"; RUN_ID="${2:?用法: wait <flowId> <runId>}"
    while :; do
      # 网关重启之类的瞬断不当终态：取不到行就稍后再试
      ROW=$(api "$GW/runs?flowId=$FLOW_ID" \
        | pick "json.dumps(next(r for r in d['data'] if r['runId'] == sys.argv[2]), ensure_ascii=False)" \
        "$RUN_ID") || { sleep 5; continue; }
      case "$(printf '%s' "$ROW" | pick "d['status']")" in
        pending | running | awaiting_input) sleep 15 ;;
        *) printf '%s\n' "$ROW"; break ;;
      esac
    done
    ;;

  report)
    FLOW_ID="${1:?用法: report <flowId>}"
    TMP=$(mktemp -d)
    trap 'rm -rf "$TMP"' EXIT
    api "$GW/runs?flowId=$FLOW_ID" > "$TMP/runs.json"
    api -X POST "$GW/runs/summary" -d "{\"flowIds\":[\"$FLOW_ID\"]}" > "$TMP/ledger.json"
    for RUN_ID in $(pick "' '.join(r['runId'] for r in d['data'])" < "$TMP/runs.json"); do
      api "$GW/workflows/runs/$RUN_ID/node-spans" > "$TMP/spans-$RUN_ID.json"
    done
    python3 - "$TMP" <<'PY'
import glob
import json
import os
import sys
from datetime import datetime

tmp = sys.argv[1]
runs = sorted(json.load(open(os.path.join(tmp, 'runs.json')))['data'], key=lambda r: r.get('startedAt') or '')
summaries = json.load(open(os.path.join(tmp, 'ledger.json')))['data'].get('summaries', [])
# 一期交得出的东西：案例模板里三个确定性整形节点的产出
DELIVERABLES = ('交付整理', '证据清单', '核查报告')


def spans(run_id):
    path = os.path.join(tmp, f'spans-{run_id}.json')
    if not os.path.exists(path):
        return []
    d = json.load(open(path))
    return d.get('data', d).get('spans', [])


def text_of(output):
    # customFunction 节点的返回值包在 { value } 里（text / content 是其余节点类型的形状）
    if isinstance(output, str):
        return output
    if isinstance(output, dict):
        for k in ('text', 'content', 'value'):
            if isinstance(output.get(k), str):
                return output[k]
    return ''


def ts(v):
    return datetime.fromisoformat(v.replace('Z', '+00:00')) if v else None


print('=== 每期总账 ===')
for r in runs:
    mins = (r.get('durationMs') or 0) / 60000
    print(
        f"{(r.get('startedAt') or '')[5:16]}  {r['status']:13} {mins:5.1f} 分  "
        f"cost=${(r.get('cost') or 0):.4f}  priced={r.get('priced')}  "
        f"tokens={r.get('tokens')}  {r['runId'][:8]}"
    )

print('\n=== 分阶段（每期；占该期各阶段花销之和的比例） ===')
for r in runs:
    billed = [s for s in spans(r['runId']) if s.get('cost') is not None]
    total = sum(s['cost'] for s in billed)
    for s in sorted(billed, key=lambda s: s.get('startedAt') or ''):
        t = s.get('tokens') or {}
        share = 100 * s['cost'] / total if total else 0
        # 标签是中文：按显示宽度（CJK 占两列）补齐，对不齐 terminal
        label = s.get('nodeLabel') or ''
        pad = ' ' * max(0, 9 - sum(2 if ord(c) > 0x2E80 else 1 for c in label))
        print(
            f"{r['runId'][:8]}  {label}{pad}{(s.get('durationMs') or 0) / 1000:5.0f} 秒  "
            f"cost=${s['cost']:.4f} ({share:4.1f}%)  "
            f"输入 {t.get('inputTokens') or 0} / 输出 {t.get('outputTokens') or 0} token"
        )

print('\n=== 案例账本（POST /runs/summary 读面） ===')
e = (summaries[0].get('economics') if summaries else None) or {}
if not e:
    print('（该流程还没有运行）')
else:
    yield_rate = e.get('yieldRate')
    per_item = e.get('costPerDeliverable')
    print(
        f"成品 {e.get('completed')} / 已结束 {e.get('settled')}"
        f"（在途 {e.get('active')}）  成品率 {f'{yield_rate:.0%}' if yield_rate is not None else '—'}"
        f"  总花销 ${e.get('cost'):.4f}  每份 {f'${per_item:.4f}' if per_item is not None else '—'}"
        f"{'  ≥（有未计价的运行，成本是下限）' if not e.get('priced') else ''}"
        f"  浪费 ${e.get('wastedCost'):.4f}"
    )

# 开源提效的两个量：吞吐（份 / 小时）与单份产出（一期交几件、多大）
print('\n=== 吞吐 ===')
timed = [r for r in runs if r.get('startedAt') and r.get('finishedAt')]
if len(timed) >= 2:
    hours = (max(ts(r['finishedAt']) for r in timed) - min(ts(r['startedAt']) for r in timed)).total_seconds() / 3600
    done = sum(1 for r in timed if r['status'] == 'completed')
    if hours > 0:
        print(
            f'{len(timed)} 次运行从最早开始到最晚结束共 {hours * 60:.1f} 分钟，'
            f'其中 {done} 份成品 → {done / hours:.1f} 份 / 小时'
            '（串行起的运行含中间空档）'
        )
else:
    print('（不足两次已结束的运行，算不出批次吞吐）')

print('\n=== 单份产出（最近一期成品） ===')
latest = next((r for r in reversed(runs) if r['status'] == 'completed'), None)
if not latest:
    print('（还没有成品）')
else:
    items = [(s.get('nodeLabel'), text_of(s.get('output'))) for s in spans(latest['runId'])]
    for label in DELIVERABLES:
        size = next((len(t) for name, t in items if name == label), None)
        print(f'  {label}：{f"{size} 字符" if size is not None else "（该流程没有这个节点）"}')
PY
    ;;

  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
