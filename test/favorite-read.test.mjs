import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const base = new URL('../', import.meta.url);
const context=vm.createContext({});
vm.runInContext(readFileSync(new URL('src/index.js',base),'utf8'), context);
const plugin=context.meloxPlugin;
const makeTrack=n=>({id:String(n).padStart(22,'0'),type:'track',name:'Track '+n});
function host(handler) {
  return {account:{id:'local'}, http:{request:async req=>{
    const url=new URL(req.url);
    assert.equal(req.method,'GET'); assert.equal(req.credential,'active');
    assert.equal(url.origin+url.pathname,'https://api.spotify.com/v1/me/tracks');
    assert.equal(req.body,undefined);
    return {status:200,body:JSON.stringify(handler(+url.searchParams.get('offset'),+url.searchParams.get('limit')))};
  }}};
}
const chunk=(offset,limit,total)=>({offset,limit,total,items:Array.from({length:Math.min(limit,Math.max(0,total-offset))},(_,i)=>{
  const row=makeTrack(offset+i);
  return i%3===0?{track:row}:i%3===1?{item:row}:row;
})});
test('read-only capability declared and 100 + 2 saved songs emitted in stable order',async()=>{
  assert.ok(JSON.parse(readFileSync(new URL('manifest.json',base))).capabilities.includes('favoriteTracksRead'));
  const calls=[];const h=host((o,l)=>{calls.push([o,l]);return chunk(o,l,102)});
  const a=await plugin.favoriteTracksPage(1,100,h), b=await plugin.favoriteTracksPage(2,100,h);
  assert.deepEqual(calls,[[0,50],[50,50],[100,50]]);
  assert.deepEqual(Array.from([...a.items,...b.items],v=>v.id),Array.from({length:102},(_,i)=>makeTrack(i).id));
  assert.equal(a.total,102);assert.equal(a.hasMore,true);assert.equal(b.hasMore,false);
});
test('empty authoritative; unauthenticated, invalid limits, changed totals and incomplete rows fail',async()=>{
  assert.equal((await plugin.favoriteTracksPage(1,100,host((o,l)=>chunk(o,l,0)))).items.length,0);
  await assert.rejects(plugin.favoriteTracksPage(1,100,{account:null}),{code:'LOGIN_REQUIRED'});
  await assert.rejects(plugin.favoriteTracksPage(0,100,{}),{code:'INVALID_ARGUMENT'});
  for(const handler of [
    (o,l)=>chunk(o,l,o===0?120:119), (o,l)=>({...chunk(o,l,100),offset:o+1}),
    (o,l)=>({...chunk(o,l,100),items:[]}), (o,l)=>({...chunk(o,l,1),items:[{track:null}]}),
    (o,l)=>({...chunk(o,l,2),items:[{track:makeTrack(0)},{track:makeTrack(0)}]})
  ]) await assert.rejects(plugin.favoriteTracksPage(1,100,host(handler)),{code:'INVALID_ARGUMENT'});
});
