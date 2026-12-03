export function reviewPremises(premises,rejectedIds){
 if(!Array.isArray(premises)||!Array.isArray(rejectedIds))throw Error("Premises and rejected IDs must be arrays");
 const map=new Map();
 for(const p of premises){if(!p||typeof p.id!=="string"||!p.id.trim()||map.has(p.id)||typeof p.statement!=="string"||!p.statement.trim()||!["verified","unverified","rejected"].includes(p.status)||!Array.isArray(p.dependsOn)||!p.dependsOn.every(x=>typeof x==="string")||((p.status==="verified"||p.status==="rejected")&&(typeof p.evidenceRef!=="string"||!p.evidenceRef.trim())))throw Error("Invalid premise or missing evidence reference");map.set(p.id,p);}
 for(const p of map.values())for(const d of p.dependsOn)if(!map.has(d))throw Error("Unknown dependency: "+d);
 const visiting=new Set(),done=new Set(),order=[];
 function visit(id){if(visiting.has(id))throw Error("Circular premise dependency");if(done.has(id))return;visiting.add(id);for(const d of map.get(id).dependsOn)visit(d);visiting.delete(id);done.add(id);order.push(id);}
 for(const id of map.keys())visit(id);
 const rejected=new Set([...rejectedIds,...premises.filter(p=>p.status==="rejected").map(p=>p.id)]);
 for(const id of rejected)if(!map.has(id))throw Error("Unknown rejected premise");
 const affected=new Set(rejected);
 for(const id of order)if(map.get(id).dependsOn.some(d=>affected.has(d)))affected.add(id);
 return {rejected:[...rejected],recompute:order.filter(x=>affected.has(x)&&!rejected.has(x)),unchanged:order.filter(x=>!affected.has(x)),unknown:order.filter(x=>map.get(x).status==="unverified"&&!affected.has(x)),note:"Dependency analysis of supplied claims; references are not independently authenticated. Recompute only affected conclusions; retain independent observations."};
}

export function compareRoutes(options){
 if(!Array.isArray(options)||!options.length)throw Error("Provide available route alternatives");
 const kinds=["continue","modify","alternative","delegate","hold"];
 const axes={contribution:1,quality:1,evidence:1,success:1,time:-1,cost:-1,rework:-1,intervention:-1};
 const ids=new Set();
 for(const o of options){
  if(!o||typeof o.id!=="string"||!o.id.trim()||ids.has(o.id)||!kinds.includes(o.kind)||typeof o.reason!=="string"||!o.reason.trim()||typeof o.reversible!=="boolean"||!["candidate","blocked","unknown"].includes(o.status)||!o.metrics||typeof o.metrics!=="object"||Array.isArray(o.metrics))throw Error("Invalid route candidate");
  ids.add(o.id);
  if(o.status==="blocked"&&!(typeof o.constraintRef==="string"&&o.constraintRef.trim()))throw Error("Blocked route needs actual constraint reference");
  for(const [k,v] of Object.entries(o.metrics)){
   if(!Object.hasOwn(axes,k))throw Error("Unknown comparison axis "+k);
   if(v===null)continue;
   if(!v||!Number.isFinite(v.low)||!Number.isFinite(v.high)||v.low>v.high||v.low<0||!["measured","fixture","estimate","assumption"].includes(v.basis)||typeof v.ref!=="string"||!v.ref.trim())throw Error("Invalid metric bounds or basis");
  }
 }
 const eligible=options.filter(o=>o.status!=="blocked");
 function dominates(a,b){let strict=false;for(const [k,dir] of Object.entries(axes)){const x=a.metrics[k],y=b.metrics[k];if(!x||!y)return false;if(dir===1){if(x.low<y.high)return false;if(x.low>y.high)strict=true;}else{if(x.high>y.low)return false;if(x.high<y.low)strict=true;}}return strict;}
 const remaining=eligible.filter(a=>!eligible.some(b=>a!==b&&dominates(b,a)));
 return {nondominated:remaining.map(o=>o.id),blocked:options.filter(o=>o.status==="blocked").map(o=>({id:o.id,ref:o.constraintRef})),notCompared:kinds.filter(k=>!options.some(o=>o.kind===k)),unknownMetrics:eligible.map(o=>({id:o.id,axes:Object.keys(axes).filter(k=>o.metrics[k]==null)})),reversibleCandidates:remaining.filter(o=>o.reversible).map(o=>o.id),note:"Supplied ranges and constraints are claims, not independent proof. No weights invented. Unknowns do not require blanket waiting: choose a reversible route or test the decision-changing uncertainty. This result grants no new authority."};
}

// A route can cite premises for its feasibility and independently for individual
// measurements. Keep its original claims in the decision record for later review.
export function assessDecision(options, premises = [], rejectedIds = []) {
 const impact = reviewPremises(premises, rejectedIds);
 compareRoutes(options); // Validate the original claims, including invalidated metrics.
 const known = new Set(premises.map(p => p.id));
 const stale = new Set([...impact.rejected, ...impact.recompute]);
 function affected(dependencies = []) {
  if (!Array.isArray(dependencies) || dependencies.some(id => !known.has(id)))
   throw Error("Invalid or unknown route premise dependency");
  return [...new Set(dependencies.filter(id => stale.has(id)))];
 }

 const reassessRoutes = [];
 const reassessMetrics = [];
 const candidates = [];
 for (const option of options) {
  const reasons = affected(option.dependsOn);
  const metrics = {...option.metrics};
  for (const [axis, metric] of Object.entries(metrics)) {
   if (metric === null) continue;
   const ids = affected(metric.dependsOn);
   if (ids.length) {
    metrics[axis] = null;
    reassessMetrics.push({id: option.id, axis, premises: ids});
   }
  }
  if (reasons.length) {
   reassessRoutes.push({id: option.id, premises: reasons});
  } else {
   candidates.push({...option, metrics});
  }
 }

 const routes = candidates.length ? compareRoutes(candidates) : {
  nondominated: [], blocked: [], unknownMetrics: [], reversibleCandidates: [],
  notCompared: ["continue", "modify", "alternative", "delegate", "hold"],
  note: "All supplied routes require reassessment."
 };
 // A hypothetical route must not suppress a currently available reversible step.
 const ready = candidates.filter(option => option.reversible && option.status === "candidate");
 routes.availableReversible = ready.length ? compareRoutes(ready).nondominated : [];
 routes.reassessRoutes = reassessRoutes;
 routes.reassessMetrics = reassessMetrics;
 return {routes, premises: impact};
}
