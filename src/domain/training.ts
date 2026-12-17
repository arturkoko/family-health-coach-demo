type WorkSet = { load:number;reps:number;reserve:number|null }

export function nextLoad(sessions:WorkSet[][], available:number[], workSets:number, repsMax:number):number|null {
  if (sessions.length<2) return null
  const previous = sessions.slice(0,2)
  const load = previous[0][0]?.load
  if (load===undefined || !previous.every((sets) => sets.length===workSets
    && sets.every((set)=>set.load===load && set.reps>=repsMax && set.reserve!==null && set.reserve>0))) return null
  return [...available].sort((a,b)=>a-b).find((candidate)=>candidate>load) ?? null
}
