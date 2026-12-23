// Host-only resource admission contract. No filesystem or execution side effects.
export function resolveResourceAdmission({resources={},goalKey,required=false}) {
  const demand=resources.resourceJobs?.[goalKey];
  const enabled=resources.resourceAdmissionEnabled===true;
  if(required && (!enabled || !demand)) return {mode:'PAUSE',reason:'RESOURCE_POLICY_CHANGED'};
  if(!enabled || !demand) return {mode:'LEGACY'};
  return {mode:'ADMIT',demand,approvalRef:resources.learningApprovals?.[goalKey]??null};
}
export function gpuMemoryEstimate({weightBytes,kvBytes,workspaceBytes,weightCapBytes}) {
  const cap=weightCapBytes??weightBytes;
  if(![weightBytes,kvBytes,workspaceBytes,cap].every(x=>Number.isFinite(x)&&x>=0)) throw Error('invalid GPU demand');
  // No confirmed backend placement: reserve all KV/workspace on GPU and retain full host RAM estimate.
  return Math.min(weightBytes,cap)+kvBytes+workspaceBytes;
}
