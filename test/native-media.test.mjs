import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), context);
const plugin = context.meloxPlugin;
const id = 'AbCdEfGhIjKlMnOpQrStUv';
const host = {account:{id:'opaque'},http:{request(){ throw Error('metadata API does not serve whole tracks'); }}};

test('Spotify delegates only the original ID after host confirms native authorization', async()=>{
  for (const method of ['resolvePlayback','resolveDownload']) {
    assert.equal((await plugin[method]({id},'high',host)).type,'loginRequired');
    assert.equal((await plugin[method]({id,spotifyNativeMediaAvailable:true},'high',{...host,account:null})).type,'loginRequired');
    const value = await plugin[method]({id,spotifyNativeMediaAvailable:true,url:'file:///foreign'},'high',host);
    assert.deepEqual(JSON.parse(JSON.stringify(value)),{type:'nativeAccountMedia',id});
    assert.equal((await plugin[method]({id,spotifyNativeMediaAvailable:true,availability:'previewOnly'},'high',host)).type,'unavailable');
    assert.equal((await plugin[method]({id:'file:///foreign',spotifyNativeMediaAvailable:true},'high',host)).type,'unavailable');
  }
});
