import { recordReconcile } from "./reconcile-core.mjs";
export function execute(task, plan) {
  if(plan?.action==="record_reconcile")return recordReconcile(task,plan);
  if (!task || !Array.isArray(task.rows) || !task.rows.length || !task.expected || typeof task.expected !== "object" || Array.isArray(task.expected)) throw Error("invalid task");
  if (!plan || !["group_sum","group_count"].includes(plan.action) || typeof plan.group !== "string" || typeof plan.reason !== "string" || !plan.reason.trim()) throw Error("invalid plan");
  const counts = new Map();
  for (const row of task.rows) {
    if (!Object.hasOwn(row, plan.group) || typeof row[plan.group] !== "string") throw Error("invalid grouping column");
    const key = row[plan.group];
    let amount = 1;
    if (plan.action === "group_sum") {
      if (typeof plan.value !== "string" || !Object.hasOwn(row, plan.value) || !Number.isFinite(row[plan.value])) throw Error("invalid numeric column");
      amount = row[plan.value];
    }
    counts.set(key, (counts.get(key) ?? 0) + amount);
  }
  const result = Object.fromEntries(counts);
  const keys = Object.keys(task.expected).sort();
  const pass = JSON.stringify(Object.keys(result).sort()) === JSON.stringify(keys) && keys.every(k => Number.isFinite(task.expected[k]) && result[k] === task.expected[k]);
  return {result, pass, expected:task.expected};
}

export function parseTask(body) {
  const m = body.match(/```myai-task\s*\n([\s\S]*?)\n```/);
  if (!m) throw Error("Medium task contract missing");
  const t = JSON.parse(m[1]);
  if (typeof t.goal !== "string" || !t.goal.trim()) throw Error("task goal missing");
  return t;
}

export function parent(body, label) {
  const matches = [...body.matchAll(new RegExp("^"+label+": #([1-9][0-9]*)\\s*$","gm"))];
  if (matches.length !== 1) throw Error("one explicit "+label+" required");
  return Number(matches[0][1]);
}
