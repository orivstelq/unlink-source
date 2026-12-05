import type { Instrumentation } from 'next';
import {recordDeletionDiagnostic} from './lib/http-test-diagnostics';
export const onRequestError:Instrumentation.onRequestError=(error,request)=>{
 if(request.path==='/api/account/delete'&&request.method==='POST'){
  const value=request.headers['x-unlink-test-request'];
  if(typeof value==='string')recordDeletionDiagnostic(new Headers({'x-unlink-test-request':value}),'framework-error',error);
 }
};
