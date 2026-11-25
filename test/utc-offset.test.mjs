import assert from 'node:assert/strict';
import test from 'node:test';
import { utcOffsetLabel } from '../public/js/utc-offset.js';

test('timezone column shows current signed UTC offsets including fractional hours', () => {
  const winter = Date.UTC(2026, 0, 20, 12);
  assert.equal(utcOffsetLabel('Asia/Hong_Kong', winter), 'UTC+8');
  assert.equal(utcOffsetLabel('America/New_York', winter), 'UTC-5');
  assert.equal(utcOffsetLabel('Asia/Kolkata', winter), 'UTC+5:30');
  assert.equal(utcOffsetLabel('America/St_Johns', winter), 'UTC-3:30');
  assert.equal(utcOffsetLabel('Asia/Kathmandu', winter), 'UTC+5:45');
  assert.equal(utcOffsetLabel('UTC', winter), 'UTC+0');
  assert.equal(utcOffsetLabel('America/New_York', Date.UTC(2026, 6, 20, 12)), 'UTC-4');
  assert.equal(utcOffsetLabel(null, winter), null);
  assert.equal(utcOffsetLabel('Mars/Unknown', winter), null);
});
