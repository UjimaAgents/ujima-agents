import { expect, it } from 'vitest';
import { spokenStep } from './spoken-steps.js';

it.each([
  ['computer', { action: 'open', app: 'Google Chrome', text: 'https://play.google.com/console?token=hunter2' }, 'opening play.google.com in Google Chrome'],
  ['computer', { action: 'press', app: 'Google Chrome', target: { name: 'Crashes' }, then: [{ action: 'read' }] }, 'pressing “Crashes” in Google Chrome, and 1 more step'],
  ['computer', { action: 'type', app: 'Mail', text: 'hunter2', secret: true, target: { name: 'Password' } }, 'typing into “Password” in Mail'],
  ['computer', { action: 'key', app: 'Mail', text: 'hunter2' }, 'pressing a key in Mail'],
  ['shell', { command: 'curl -H "key: hunter2"' }, 'running a command'],
  ['write', { resourcePath: '/work/notes.md', content: 'hunter2' }, 'changing notes.md'],
  ['fetch', { url: 'https://me:hunter2@docs.example.com/a' }, 'reading a web page'],
  ['something.new', { text: 'hunter2' }, 'using a tool'],
  ['channel.reply', { content: 'hunter2' }, undefined],
])('says a step of %s without anything private: %j', (tool, args, words) => {
  expect(spokenStep(tool, args)).toBe(words);
});
