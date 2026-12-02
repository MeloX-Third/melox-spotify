import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const sandbox = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), sandbox);
const plugin = sandbox.meloxPlugin;
const track = { title: 'Song & More', artists: [{name: 'Artist'}], durationMs: 123000 };
const reply = body => ({status: 200, body: JSON.stringify(body)});

test('requests matching timed lyrics without credentials', async () => {
  const result = await plugin.lyrics(track, {http: {request(request) {
    const url = new URL(request.url);
    assert.equal(url.host, 'lrclib.net');
    assert.equal(url.searchParams.get('track_name'), track.title);
    assert.equal(url.searchParams.get('duration'), '123');
    assert.equal(request.credential, undefined);
    return reply({duration: 124, syncedLyrics: '[00:02.25]Line\n[00:01.10]'});
  }}});
  assert.deepEqual(JSON.parse(JSON.stringify(result.lines)), [{timeMs: 1100, text: ''}, {timeMs: 2250, text: 'Line'}]);
});

test('rejects recordings with a different duration and preserves untimed text', async () => {
  let calls = 0;
  const host = {http: {request() {
    calls++;
    return reply(calls === 1 ? {duration: 199, plainLyrics: 'Wrong recording'} : {duration: 123, plainLyrics: 'Line'});
  }}};
  const result = await plugin.lyrics(track, host);
  assert.equal(calls, 2);
  assert.equal(result.isUnsynchronized, true);
  assert.equal(result.lines[0].text, 'Line');
});
