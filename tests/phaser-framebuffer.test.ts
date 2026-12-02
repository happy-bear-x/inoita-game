import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const require=createRequire(import.meta.url);
execFileSync(process.execPath,['tools/patch-phaser.ts']);
const bundle=readFileSync('node_modules/phaser/dist/phaser.esm.js','utf8');
const start=bundle.indexOf('var WebGLFramebufferWrapper = new Class({');
const end=bundle.indexOf('module.exports = WebGLFramebufferWrapper;',start);
assert.ok(start>=0&&end>start);
const Wrapper=runInNewContext(bundle.slice(start,end)+';WebGLFramebufferWrapper',{
  Class:require('../node_modules/phaser/src/utils/Class.js'),errors:{36061:'Framebuffer Unsupported'},
});

function fixture(status:number){
  const framebuffer={},renderbuffer={},texture={width:8,height:8,webGLTexture:{}};
  const textures=new Set([texture]),deleted:unknown[]=[],bindings:{framebuffer?:unknown;renderbuffer?:unknown}={};
  const renderer={gl:{FRAMEBUFFER_COMPLETE:36053,
    createFramebuffer:()=>framebuffer,deleteFramebuffer:(value:unknown)=>deleted.push(value),
    createRenderbuffer:()=>renderbuffer,deleteRenderbuffer:()=>{},
    framebufferTexture2D:()=>{},framebufferRenderbuffer:()=>{},renderbufferStorage:()=>{},checkFramebufferStatus:()=>status,
  },glWrapper:{updateBindingsFramebuffer:(state:{bindings:object})=>Object.assign(bindings,state.bindings),updateBindingsRenderbuffer:()=>{}},
  deleteTexture:(value:typeof texture)=>textures.delete(value)};
  return {renderer,texture,textures,deleted,bindings,framebuffer};
}

test('runtime framebuffer constructor frees its color texture and binding on failure',()=>{
  const f=fixture(36061);
  for(let i=0;i<3;i++){
    f.textures.add(f.texture);
    assert.throws(()=>new Wrapper(f.renderer,[f.texture],true,false),/Framebuffer Unsupported/);
    assert.equal(f.textures.size,0);assert.equal(f.bindings.framebuffer,null);
  }
  assert.equal(f.deleted.length,3);
});

test('successful runtime framebuffer remains alive until normal disposal',()=>{
  const f=fixture(36053),wrapper=new Wrapper(f.renderer,[f.texture],true,false);
  assert.equal(f.textures.size,1);assert.equal(f.deleted.length,0);
  wrapper.destroy();assert.equal(f.textures.size,0);assert.deepEqual(f.deleted,[f.framebuffer]);
});

test('runtime ImageFile awaits img.decode() before revoking blob URL or completing process',async()=>{
  const imgStart=bundle.indexOf('var ImageFile = new Class({');
  const imgEnd=bundle.indexOf("FileTypesManager.register('image', function",imgStart);
  assert.ok(imgStart>=0&&imgEnd>imgStart);
  const events:string[]=[];
  let resolveDecode!:()=>void,rejectDecode!:(reason?:unknown)=>void;
  let decodeMode:'pending'|'reject'|'missing'='pending';
  class FakeImage{
    crossOrigin?:string;
    onload?:()=>void;
    onerror?:()=>void;
    decode?:()=>Promise<void>;
    constructor(){
      if(decodeMode!=='missing'){
        this.decode=()=>new Promise<void>((resolve,reject)=>{
          events.push('decode-start');
          if(decodeMode==='reject'){reject(new Error('EncodingError'));return;}
          resolveDecode=resolve;rejectDecode=reject;
        });
      }
    }
  }
  function FakeFile(this:Record<string,unknown>){this.xhrLoader={response:'blob-data'};}
  Object.assign(FakeFile,{
    createObjectURL:(img:FakeImage)=>{events.push('create-url');img.onload?.();},
    revokeObjectURL:()=>{events.push('revoke-url');},
  });
  const PatchedImageFile=runInNewContext(bundle.slice(imgStart,imgEnd)+';ImageFile',{
    Class:require('../node_modules/phaser/src/utils/Class.js'),
    File:FakeFile,
    CONST:{FILE_PROCESSING:12},
    IsPlainObject:()=>false,
    GetFastValue:()=>undefined,
    Image:FakeImage,
  }) as {prototype:{onProcess:(this:Record<string,unknown>)=>void}};

  // 1. 正常异步 decode：onload 时不提前释放 blob URL，等后台解码完成后再 revoke + onProcessComplete。
  const file1:Record<string,unknown>={crossOrigin:'anonymous',xhrLoader:{response:'blob'},onProcessComplete:()=>events.push('complete')};
  PatchedImageFile.prototype.onProcess.call(file1);
  assert.deepEqual(events,['create-url','decode-start'],'decode 完成前不能提前调 onProcessComplete 或 revokeObjectURL');
  resolveDecode();
  await Promise.resolve();
  assert.deepEqual(events,['create-url','decode-start','revoke-url','complete']);

  // 2. decode 拒绝时依然释放 blob URL 并交由后续纹理校验处理，不泄漏也不挂死队列。
  events.length=0;decodeMode='reject';
  const file2:Record<string,unknown>={xhrLoader:{response:'blob'},onProcessComplete:()=>events.push('complete')};
  PatchedImageFile.prototype.onProcess.call(file2);
  await Promise.resolve();
  assert.deepEqual(events,['create-url','decode-start','revoke-url','complete']);

  // 3. 解码途中文件已被销毁（data 置空）时仍释放 blob URL，但不再触发已销毁文件的 onProcessComplete。
  events.length=0;decodeMode='pending';
  const file3:Record<string,unknown>={xhrLoader:{response:'blob'},onProcessComplete:()=>events.push('complete')};
  PatchedImageFile.prototype.onProcess.call(file3);
  file3.data=null;
  rejectDecode(new Error('aborted'));
  await Promise.resolve();
  assert.deepEqual(events,['create-url','decode-start','revoke-url']);
});

test('runtime patches are idempotent',()=>{
  execFileSync(process.execPath,['tools/patch-phaser.ts']);
  assert.equal(readFileSync('node_modules/phaser/dist/phaser.esm.js','utf8'),bundle);
});
