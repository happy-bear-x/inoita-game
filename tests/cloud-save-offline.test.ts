import assert from 'node:assert/strict';
import test from 'node:test';
import { CloudSaveClient } from '../src/application/cloud-save.ts';

test('an APK page without an injected endpoint reports unsupported without sending a request',async()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{value:{hostname:'appassets.androidplatform.net'},configurable:true});
  let calls=0;
  try{
    const client=new CloudSaveClient({
      storage:{read:()=>undefined,write:()=>{},clear:()=>{}},
      fetch:async()=>{calls+=1;return new Response('{}');},
    });
    const result=await client.list();
    assert.equal(result.ok,false);if(result.ok)return;
    assert.equal(result.error.code,'unsupported');
    assert.equal(calls,0,'没有地址时不发无意义请求');
  }finally{
    if(descriptor)Object.defineProperty(globalThis,'location',descriptor);
    else delete (globalThis as {location?:unknown}).location;
  }
});
