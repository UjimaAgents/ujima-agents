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
  if (cmd === 'status') return { trusted: world.trusted };
  if (cmd === 'pill' || cmd === 'ask') return {};
  if (cmd === 'apps') return { apps: world.apps };
  if (cmd === 'open') return { pid: world.apps.find((app) => app.bundleId === bundleId).pid ?? 1 };
  if (!world.trusted) throw new Fail('No permission', 'access');
  if (world.person && !request.fresh) throw new Fail('The person uses the app now.', 'person');
  if (request.fresh) change({ person: false });
  const view = () => {
    const { window, dialog = false, controls, language = 'en' } = read();
    return { window, dialog, controls, language, cut: false, menus: ['File'] };
  };
  if (cmd === 'look') return view();
  if (world.crash) process.exit(1);
  appendFileSync(world.log, `${cmd} ${request.name ?? request.path?.join('>') ?? ''} ${request.text ?? ''}`.trim() + '\n');
  if (world.slow) return undefined;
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
