import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {shelfCommand} from '../src/lib/shelf-policy';
test('shelves accept exact bounded private fields and reject ownership claims',()=>{
 const create={action:'create',target:null,expectedVersion:0,input:{name:'Interview preparation',description:''}};
 assert.equal(shelfCommand(create).action,'create');
 for(const patch of [{accountId:randomUUID()},{expectedVersion:-1},{expectedVersion:1.5},{target:randomUUID()},{input:{name:'x'.repeat(81),description:''}},{input:{name:'Name',description:'x'.repeat(241)}},{input:{name:'Name',description:'',owner:randomUUID()}}])assert.throws(()=>shelfCommand({...create,...patch}));
});
test('shelf annotations never accept source snapshots or private ownership',()=>{
 const item={action:'item',target:randomUUID(),expectedVersion:0,input:{token:randomUUID(),shelfId:null,note:'Revisit this later.'}};
 assert.equal(shelfCommand(item).input.note,'Revisit this later.');
 for(const input of [{shelfId:'bad',note:''},{shelfId:null,note:'x'.repeat(1001)},{shelfId:null,note:'\ud800'},{shelfId:null,note:'',post:{body:'copy'}}])assert.throws(()=>shelfCommand({...item,input:{token:item.input.token,...input}}));
 assert.deepEqual(shelfCommand({...item,input:{...item.input,note:''}}).input,{...item.input,note:''});
});
