const host='search.main.keen-cerf-qe00evw.cribl.cloud';
await Promise.all([20000,8088,10200].map(async port=>{
 try{const res=await fetch(`https://${host}:${port}/`,{method:'HEAD',signal:AbortSignal.timeout(10000)});console.log(`${port}: HTTP ${res.status}`);}
 catch(error){console.log(`${port}: ${error.name} ${error.cause?.code??''}`);}
}));
