export function latencyDistribution(values:number[]){
 if(!values.length||values.some(value=>!Number.isFinite(value)||value<0))throw new Error("Finite timing samples required");
 const sorted=[...values].sort((a,b)=>a-b);const percentile=(fraction:number)=>Number(sorted[Math.max(0,Math.ceil(sorted.length*fraction)-1)].toFixed(3));
 return {samples:values.length,minMs:percentile(0),p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99),maxMs:percentile(1)};
}
