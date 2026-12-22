import test from 'node:test';
import assert from 'node:assert/strict';
import {measuredMediaFacts as facts} from '../candidate/measured-media.mjs';
test('measured media tier follows existing native fact mapping; never upgrades from a request',()=>{
 for(const [mime,format] of [['application/ogg','ogg'],['audio/ogg','ogg'],['audio/vorbis','ogg'],['AUDIO/OPUS; codecs=opus','ogg'],[' Audio/MP4 ','m4a'],['audio/mpeg','mp3']]){
  assert.deepEqual(facts(mime,255999),{format,bitrate:255999,tier:'standard'});
  assert.deepEqual(facts(mime,256000),{format,bitrate:256000,tier:'high'});
 }
 assert.deepEqual(facts('audio/unknown',100),{format:null,bitrate:100,tier:null});
 for(const n of [0,-1,2000001,1.5,NaN,'320000',undefined])assert.deepEqual(facts('audio/mp4',n),{format:'m4a',bitrate:null,tier:null});
 assert.equal(facts(null,2000000).tier,null);
});
