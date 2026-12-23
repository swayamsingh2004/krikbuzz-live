// With a fake LLM: anything that invents a number is thrown away.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { sleep, startServer } from './helpers.js';

let t;
let nextReply = '';
let calls = 0;
const fakeFetch = async () => {
  calls += 1;
  return new Response(JSON.stringify({ choices: [{ message: { content: nextReply } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
};

before(async () => {
  t = await startServer({ llm: { apiKey: 'fake', baseUrl: 'http://llm.invalid', model: 'fake', provider: 'custom' } }, { fetchImpl: fakeFetch });
  for (let i = 0; i < 20; i++) await t.bowl();
});
after(() => t.close());

test('LLM answer with an invented number is refused', async () => {
  nextReply = JSON.stringify({ answerable: true, answer: 'The fielding side has taken 97 catches today.' });
  const r = await t.api('POST', '/api/matches/demo/ask', { body: { question: 'How has the fielding been?' } });
  assert.equal(r.body.source, 'refusal');
  assert.ok(calls > 0, 'LLM was consulted for a non-deterministic question');
});

test('LLM answer that only uses known facts is accepted', async () => {
  const { state } = (await t.api('GET', '/api/matches/demo')).body;
  const inn = state.innings[0];
  nextReply = JSON.stringify({ answerable: true, answer: `They are ${inn.runs}/${inn.wickets} and looking steady.` });
  const r = await t.api('POST', '/api/matches/demo/ask', { body: { question: 'How has the fielding been?' } });
  assert.equal(r.body.source, 'ai');
});

test('LLM saying "not answerable" leads to a refusal', async () => {
  nextReply = JSON.stringify({ answerable: false, answer: '' });
  const r = await t.api('POST', '/api/matches/demo/ask', { body: { question: 'How has the fielding been?' } });
  assert.equal(r.body.source, 'refusal');
});

test('deterministic questions never reach the LLM', async () => {
  const before = calls;
  const r = await t.api('POST', '/api/matches/demo/ask', { body: { question: 'what is the score?' } });
  assert.equal(r.body.source, 'data');
  assert.equal(calls, before);
});

test('AI commentary that invents a number is replaced by the template line', async () => {
  nextReply = 'What a delivery, his 999th of the season!';
  const ball = await t.bowl();
  await sleep(100);
  const stored = (await t.api('GET', `/api/matches/demo/balls?since=${ball.seq - 1}`)).body.balls[0];
  assert.equal(stored.commentarySource, 'template');
  assert.ok(!stored.commentary.includes('999'));
});

test('AI moderation can block what the word list misses', async () => {
  const f = await t.fan('Sneaky');
  nextReply = JSON.stringify({ allow: false, category: 'harassment' });
  const r = await t.api('POST', '/api/matches/demo/chat', { token: f.token, body: { text: 'people from your city should all disappear' } });
  assert.equal(r.status, 422);
  nextReply = JSON.stringify({ allow: true, category: 'ok' });
  const ok = await t.api('POST', '/api/matches/demo/chat', { token: f.token, body: { text: 'Lovely cover drive' } });
  assert.equal(ok.status, 201);
});

test('a long question that only loosely matches a keyword goes to the LLM, with the data answer as fallback', async () => {
  const { state } = (await t.api('GET', '/api/matches/demo')).body;
  const inn = state.innings[state.currentInnings - 1];
  nextReply = JSON.stringify({ answerable: true, answer: `The batting side is ${inn.runs}/${inn.wickets}, ahead of the bowlers so far.` });
  const q = 'How is the batting side doing compared to the bowlers?';
  const ai = await t.api('POST', '/api/matches/demo/ask', { body: { question: q } });
  assert.equal(ai.body.source, 'ai');
  nextReply = JSON.stringify({ answerable: true, answer: 'They have 999 runs.' });
  const fallback = await t.api('POST', '/api/matches/demo/ask', { body: { question: q } });
  assert.equal(fallback.body.source, 'data', 'invented number rejected, code answer used instead of a refusal');
});
