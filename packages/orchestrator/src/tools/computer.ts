import { z } from 'zod';
import { runComputerCall } from '../services/computer.js';
import type { OrchestratorTool } from './types.js';

const place = z.number().min(0).max(10_000).optional();
const LOOKS = ['open', 'screenshot', 'apps'] as const;
const STEPS = ['read', 'wait', 'press', 'click', 'drag', 'type', 'key', 'choose', 'menu', 'scroll'] as const;

const StepSchema = z.object({
  action: z.enum(STEPS),
  n: z.number().int().positive().optional(),
  name: z.string().min(1).optional(),
  x: place,
  y: place,
  toX: place,
  toY: place,
  how: z.enum(['double', 'right', 'hover']).optional(),
  hold: z.string().optional(),
  text: z.string().max(20_000).optional(),
  path: z.array(z.string().min(1)).max(5).optional(),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  amount: z.number().min(1).max(100).optional(),
  important: z.boolean().optional(),
});
const { shape } = StepSchema;

const ComputerSchema = StepSchema.extend({
  action: z.enum([...LOOKS, ...STEPS]).describe(
    [
      'open: open an app and read its window, with "text" also a file or a web address in it. A tab that shows the site already is used again. Use this or the address field to go to a web address, never cmd+t or cmd+n.',
      'screenshot: take a picture of the window. You see it, and you can attach it to a reply.',
      'read: get the window, or with "name" find text and nearby rows. Add "direction" to scroll until found. A miss stops the sequence. wait: until ready or until "name" appears.',
      'press: press an element, the best way when it has a number or a name.',
      'click: click like a mouse on an element or a place in the last picture.',
      'drag: drag from there to toX and toY.',
      'type: replace the text of an element, or without one type where the cursor is.',
      'key: press a key or a shortcut.',
      'choose: pick an option of a popup. menu: choose from the menu bar. scroll: scroll the window, an element or a place.',
      'apps: list the apps, only when the person asks for the list.',
    ].join(' '),
  ),
  then: z.array(StepSchema).max(30).optional().describe(
    'All that you want to do after this action, in order, with the same fields as here. Batch predictable steps. Stop before a decision or a step needing its own approval. ' +
      'Example: open the app, then type name "Search", key "return", read name "Results". Name elements that you have not seen yet with "name". It waits by itself until pages are loaded and elements are there, so add no waits. It stops at the first problem and shows you the window.',
  ),
  app: z.string().min(1).optional().describe(
    'Name of the app, else the one of your last call. The name that the person used is enough, such as "word" for Microsoft Word. ' +
      'Work in different apps at the same time when it does not depend on each other: several calls in one reply, each with its "app".',
  ),
  n: shape.n.describe('Number of the element, for press, click, drag, type, choose and scroll.'),
  name: shape.name.describe('Instead of n: the text of the element, or the start of it, such as "Save".'),
  x: shape.x.describe('For click, drag and scroll without an element: pixels from the left edge of the last picture.'),
  y: shape.y.describe('Pixels from the top edge of the last picture.'),
  toX: shape.toX.describe('Where a drag ends.'),
  how: shape.how.describe('For click, when it is not a single left click.'),
  hold: shape.hold.describe('Keys to hold during a click or drag, such as "cmd" or "shift".'),
  text: shape.text.describe(
    'For type the text, for choose the option, for open a file path or web address, for key the key: return, tab, escape, space, delete, up, pagedown, f5, or a shortcut such as cmd+s, ctrl+c or cmd+shift+t.',
  ),
  path: shape.path.describe('For menu, such as ["File", "Save"].'),
  amount: shape.amount.describe('Lines for scroll, seconds for wait, or maximum scrolls for read with name and direction (default 4, capped at 6).'),
  front: z.boolean().optional().describe('For open: bring the app to the front. It takes the screen from the person, so only when the app ignores you in the background.'),
  picture: z.boolean().optional().describe('Also take a picture after the last step. Slow, so only when the text of the window does not tell enough, or when the person wants a picture.'),
  important: shape.important.describe('True when this sends, pays, buys, deletes, installs or signs in, or cannot be undone. Also for each step in "then".'),
});

export const computerTool: OrchestratorTool<typeof ComputerSchema> = {
  id: 'computer',
  schema: ComputerSchema,
  toInvocation: (args) => ({ action: 'execute', resourceType: 'app', input: args }),
  execute: runComputerCall,
};
