import assert from 'node:assert/strict';
import test from 'node:test';
import {nativeAuthJourneys,type NativeAuthFixture} from '../scripts/native-safari-auth';

test('native authentication stops before privileged lifecycle callbacks when the first browser assertion fails',async()=>{
 let groups=0,writes=0;
 const fixture:NativeAuthFixture={
  first:{email:'a@example.test',password:'synthetic-only',username:'a',profile:'a'},
  second:{email:'b@example.test',password:'synthetic-only',username:'b',profile:'b'},
  post:'post',shelf:'shelf',note:'private',insider:'insider',
  expireSecond:async()=>{writes++;},deleteFirst:async()=>{writes++;},
 };
 await assert.rejects(nativeAuthJourneys({
  navigate:async()=>{},ready:async()=>{},route:async()=>{},evaluate:async()=>false,
  group:async(_name,run)=>{groups++;await run();},
 },fixture));
 assert.equal(groups,1);assert.equal(writes,0);
});
