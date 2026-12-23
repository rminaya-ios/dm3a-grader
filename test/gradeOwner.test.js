// /grade answers a signed-in instructor, a class code, or a free-tier ticket — nobody
// else (server/lib/gradeAccess.js). This proves the check decides only WHETHER the
// call is made: the grade returned and the request sent to the AI are byte-identical
// for all three, and only the instructor's cost record carries an owner.
//
// The real server runs against a fake Anthropic API and a fake Redis on localhost, so
// no real model is called and no tokens are spent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startFakeUpstash } from './helpers/fakeRedis.js';
import { startRealServer, serverRequire as require, sessionCookie } from './helpers/realServer.js';

const User = require('./models/User.js');
const GradingEvent = require('./models/GradingEvent.js');

const GRADED = [{
  studentName: 'M110-7F3K',
  overallTier: 'P3',
  dimensions: { conceptualUnderstanding: 3, problemSolving: 3, workShown: 3, accuracy: 3 },
  problems: [],
  strengths: ['Clear steps'],
  growthAreas: [],
  feedback: 'Solid work.',
}];

let fakeAi;
const aiRequests = [];
let srv;
let redis;
let owner;
let failNext = false; // the fake AI refuses the next call

before(async () => {
  fakeAi = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (failNext) { failNext = false; res.statusCode = 400; res.end('{}'); return; }
      aiRequests.push({ url: req.url, body: JSON.parse(body) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: JSON.stringify(GRADED) }],
        stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1200, output_tokens: 300 },
      }));
    });
  });
  await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
  const aiBase = `http://127.0.0.1:${fakeAi.address().port}`;

  redis = await startFakeUpstash();
  redis.data.set('accesscode:DM3A-ABC234', JSON.stringify({ course: 'MATH110-03' }));
  srv = await startRealServer({ ...redis.env, CODE_DAILY_MAX: '2', ANTHROPIC_BASE_URL: aiBase, ANTHROPIC_API_KEY: 'test-key' });
  owner = await User.create({ email: 'grader@inst.edu', passwordHash: 'x' });
});

after(async () => {
  await srv?.stop();
  await redis?.stop();
  await new Promise((r) => fakeAi?.close(r));
});

const gradeBody = {
  contentBlocks: [{ type: 'text', text: 'Problem 1: 2x + 3 = 7, so x = 2.' }],
  systemPrompt: 'Grade with the DM3A rubric.',
  userPrompt: 'Return JSON.',
};

async function post(path, body, cookie) {
  const res = await fetch(`${srv.base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.text() };
}
const grade = (cookie, extra = {}) => post('/grade', { ...gradeBody, ...extra }, cookie);
const freeTicket = async (email) => JSON.parse((await post('/student-check-allowance', { email })).body).ticket;
const left = async (email) => JSON.parse((await post('/student-record-submission', { email })).body).remaining;

test('signed out, forged cookie, unknown code or made-up ticket: refused before the AI is called', async () => {
  const tries = [
    await grade(null),
    await grade(sessionCookie(owner, 'not-the-real-secret')),
    await grade(null, { codeContext: { code: 'DM3A-NOSUCH' } }),
    await grade(null, { freeTicket: 'a'.repeat(32) }),
    await post('/detect-work', { contentBlocks: [] }),
  ];
  for (const t of tries) {
    assert.equal(t.status, 401);
    assert.ok(JSON.parse(t.body).code);
  }
  assert.equal(aiRequests.length, 0);
});

test('an instructor, a class code and a free ticket get the identical grade; only the cost record differs', async () => {
  const instructor = await grade(sessionCookie(owner));
  const coded = await grade(null, { codeContext: { code: 'DM3A-ABC234' } });
  const free = await grade(null, { freeTicket: await freeTicket('s@school.edu') });

  assert.equal(instructor.status, 200);
  assert.equal(coded.body, instructor.body);
  assert.equal(free.body, instructor.body);
  assert.deepEqual(JSON.parse(JSON.parse(instructor.body).result), GRADED);

  assert.equal(aiRequests.length, 3);
  assert.deepEqual(aiRequests[1].body, aiRequests[0].body);
  assert.deepEqual(aiRequests[2].body, aiRequests[0].body);
  assert.ok(!JSON.stringify(aiRequests).includes('school.edu'), 'the email never reaches the AI');
  assert.ok(!srv.log().includes('school.edu'), 'or the log');

  // Cost records are written after the response (fire-and-forget), so wait for all three.
  let events = [];
  for (let i = 0; i < 50 && events.length < 3; i++) {
    events = await GradingEvent.find({}).sort({ createdAt: 1, _id: 1 }).lean();
    if (events.length < 3) await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(events.map((e) => [e.ownerId ? String(e.ownerId) : null, e.accessCode, e.courseCode]), [
    [String(owner._id), '', ''], [null, 'DM3A-ABC234', 'MATH110-03'], [null, '', ''],
  ]);
  for (const e of events) {
    assert.equal(e.submissionCount, 1);
    assert.equal(e.apiUsage.inputTokens, 1200);
  }
});

test('a submission is counted once by the server, and not at all when grading fails', async () => {
  assert.equal(await left('s@school.edu'), 4);
  assert.equal(await left('s@school.edu'), 4, 'asking does not count');
  failNext = true;
  assert.equal((await grade(null, { freeTicket: await freeTicket('s@school.edu') })).status, 500);
  assert.equal(await left('s@school.edu'), 4);
});

test("a class code stops at the day's limit", async () => {
  assert.equal((await grade(null, { codeContext: { code: 'DM3A-ABC234' } })).status, 200);
  const over = await grade(null, { codeContext: { code: 'DM3A-ABC234' } });
  assert.equal(over.status, 429);
  assert.equal(JSON.parse(over.body).code, 'CODE_LIMIT');
});
