#!/usr/bin/env node
// Stands in for the Swift helper. It speaks the same lines, but its apps are the ones in the file WORLD, and it writes each action to `log`.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const file = process.env.FAKE_COMPUTER_WORLD;
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const change = (part) => writeFileSync(file, JSON.stringify({ ...read(), ...part }));
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
class Fail extends Error {
  constructor(message, code = 'failed') {
    super(message);
    this.code = code;
  }
}

function answer({ cmd, bundleId, ...request }) {
  const world = read();
  if (cmd === 'status') return { trusted: world.trusted, pictures: world.pictures !== false };
  if (cmd === 'pill' || cmd === 'ask') return {};
  if (cmd === 'frame' && world.frames) appendFileSync(world.frames, 'frame\n');
  if (cmd === 'frame') return world.pictures === false ? {} : { image: 'AAAA', width: 960, height: 600, pointer: { x: 0.5, y: 0.25, act: 'press', count: 1 } };
  if (cmd === 'apps') return { apps: world.apps };
  if (cmd === 'open' && request.text) appendFileSync(world.log, `open ${request.text}\n`);
  if (cmd === 'open') return { pid: world.apps.find((app) => app.bundleId === bundleId).pid ?? 1 };
  if (!world.trusted) throw new Fail('No permission', 'access');
  const view = () => {
    const { window, dialog = false, lost = false, controls, language = 'en' } = read();
    return { window, dialog, lost, controls, language, cut: false, menus: ['File'] };
  };
  if (cmd === 'look') return view();
  if (cmd === 'wait') {
    if (world.loads) change({ loads: undefined, ...world.loads });
    return view();
  }
  if (cmd === 'screenshot') {
    if (world.pictures === false) throw new Fail('No pictures', 'screen');
    const picture = (...start) => Buffer.concat([Buffer.from(start), Buffer.alloc(200)]).toString('base64');
    return { data: picture(0x89, 0x50, 0x4e, 0x47), small: picture(0xff, 0xd8, 0xff, 0xe0), width: 1280, height: 800 };
  }
  if (world.crash) process.exit(1);
  if (world.fail === cmd) throw new Fail('The app did not take it.');
  const where = request.name ?? request.path?.join('>') ?? (request.x === undefined ? '' : `${request.x},${request.y}`);
  appendFileSync(world.log, [cmd, where, request.how, request.text].filter(Boolean).join(' ') + '\n');
  // One app can hang while the others go on.
  if (world.slow === true || world.slow === bundleId) return undefined;
  if (cmd === 'scroll' && world.pages?.length) change({ ...world.pages[0], pages: world.pages.slice(1) });
  if (cmd === 'type') change({ controls: world.controls.map((item) => (item.n === request.n ? { ...item, value: request.text } : item)) });
  if (cmd === 'press' && world.after?.[request.name]) change(world.after[request.name]);
  return view();
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, ...request } = JSON.parse(line);
    try {
      const result = answer(request);
      if (result) say({ id, ...result });
    } catch (error) {
      say({ id, error: error.message, code: error.code });
    }
  })
  .on('close', () => process.exit(0));
