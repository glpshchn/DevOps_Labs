import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {normalize,handler} from './board.js';

test('space normalization',()=>assert.equal(normalize('  мой  кот '),'мой кот'));
test('empty or invalid input',()=>[null,{},' ',7].forEach(v=>assert.equal(normalize(v),null)));
test('140 code points',()=> {
  assert.equal(normalize('ё'.repeat(141)),null);
  assert.ok(normalize('🐈'.repeat(140)));
});
async function request(method, body, query, url = '/api') {
  const req = Object.assign(Readable.from([Buffer.from(body)]),{method,url});
  const result = {};
  await handler({query}, 'a')(req,{
    writeHead(code,headers){Object.assign(result,{code,headers})},
    end(data){result.body=JSON.parse(data)}
  });
  return result;
}
test('write uses a SQL parameter',async()=>{
  const reason="a'b";
  const r=await request('POST', JSON.stringify({reason}),async(sql,args)=>{
    assert.match(sql,/VALUES \(\$1\)/);
    assert.deepEqual(args,[reason]);
    return {rows:[{id:1, reason}]};
  });
  assert.equal(r.code,201);
  assert.equal(r.body.reason,reason);
});
test('GET returns rows and instance',async()=>{
  const r=await request('GET','',async()=>({rows:[{id:2}]}));
  assert.equal(r.headers['X-Instance-ID'],'a');
  assert.deepEqual(r.body,[{id:2}]);
});
test('malformed JSON',async()=>assert.equal((await request('POST','{')).code,400));
test('limit',async()=>assert.equal((await request('POST','x'.repeat(2050))).code,413));
test('health depends on DB',async()=>assert.equal((await request('GET','',async()=>{throw Error('db')},'/api/health')).code,503));
test('a saved row can be read again after a new request',async()=>{
  const rows=[];
  const query=async (sql,args)=>{
    if (sql.startsWith('INSERT')) rows.push({id:42,reason:args[0]});
    return {rows};
  };
  const saved=await request('POST',JSON.stringify({reason:' Пытался  выйти из Vim. '}),query);
  assert.equal(saved.code,201);
  assert.deepEqual(saved.body,{id:42,reason:'Пытался выйти из Vim.'});
  const loaded=await request('GET','',query);
  assert.deepEqual(loaded.body,[saved.body]);
});
test('invalid input never reaches the database',async()=>{
  let calls=0;
  for (const reason of ['   ','а'.repeat(141),'a\0b']) {
    const result=await request('POST',JSON.stringify({reason}),async()=>{calls++});
    assert.equal(result.code,400);
  }
  assert.equal(calls,0);
});
