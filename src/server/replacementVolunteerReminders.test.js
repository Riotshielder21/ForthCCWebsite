import test from 'node:test';
import assert from 'node:assert/strict';
import { sendReplacementVolunteerReminders } from './replacementVolunteerReminders.js';

const now = new Date('2027-02-01T12:00:00Z');

function fixture() {
  const member = {};
  const record = { email: 'payer@example.test', status: 'active', items: [{ lineId: 'line', status: 'active',
    replacementVolunteerHours: 40, replacementVolunteerYear: 2026, membershipIds: ['member'] }] };
  const reference = {
    get: async () => ({ data: () => record }),
    update: async (fields) => {
      for (const [path, value] of Object.entries(fields)) {
        const parts = path.split('.');
        let target = record;
        for (const part of parts.slice(0, -1)) target = target[part];
        target[parts.at(-1)] = value;
      }
    }
  };
  const subscription = { id: 'sub_test', ref: reference, data: () => record };
  const db = {
    collection: (name) => ({
      doc: (id) => ({ id, name }),
      where: () => ({ get: async () => ({ docs: [subscription] }) })
    }),
    getAll: async (...refs) => refs.map((ref) => ref.name === 'memberships'
      ? { id: ref.id, exists: true, data: () => member }
      : { exists: false, data: () => undefined }),
    runTransaction: async (action) => action({ get: (ref) => ref.get(), update: (_ref, fields) => Object.assign(record, fields) })
  };
  const sent = [];
  const run = (round = 'first', sendEmail = async (message) => { sent.push(message); return true; }) =>
    sendReplacementVolunteerReminders(db, { now, round, siteUrl: 'https://club.example.test', sendEmail });
  return { member, record, sent, run };
}

test('migration offer reminders are sent once per round and never sign up the holder', async () => {
  const { member, sent, run } = fixture();
  assert.deepEqual(await run(), { emails: 1, failures: 0 });
  assert.deepEqual(await run(), { emails: 0, failures: 0 });
  assert.deepEqual(await run('reminder'), { emails: 1, failures: 0 });
  assert.equal(sent.length, 2);
  assert.match(sent[0].body, /1 March 2027/);
  assert.match(sent[0].body, /did not sign them up/);
  assert.match(sent[0].body, /https:\/\/club\.example\.test\/volunteering/);
  assert.deepEqual(member, {});
});

test('reminders skip holders who already signed up for next year', async () => {
  const { member, sent, run } = fixture();
  member.volunteer = { inducted: true, years: { 2027: { active: true, tier: '40' } } };
  assert.deepEqual(await run(), { emails: 0, failures: 0 });
  assert.equal(sent.length, 0);
});

test('uncertain email delivery is flagged and is not automatically sent again', async t => {
  const { record, run } = fixture();
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(await run('first', async () => { throw new Error('Email timed out'); }), { emails: 0, failures: 1 });
  assert.equal(record.replacementVolunteerReminders['2027-first'].status, 'needs-review');
  assert.deepEqual(await run('reminder'), { emails: 0, failures: 1 });
});
