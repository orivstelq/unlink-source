/** Final local qualification gate; an earlier successful stage cannot mask cleanup failure. */
export function recoveryPackagingResult(checks:readonly {status:string}[],cleanup:string,failed:boolean):'PASS'|'FAIL'{
 return !failed&&checks.length>0&&checks.every(check=>check.status==='PASS')&&cleanup==='PASS'?'PASS':'FAIL';
}
