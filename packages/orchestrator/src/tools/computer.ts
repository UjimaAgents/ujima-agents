import { z } from 'zod';
import { runComputerCall } from '../services/computer.js';
import type { OrchestratorTool } from './types.js';

const ComputerSchema = z.object({
  action: z.enum(['apps', 'open', 'read', 'press', 'type', 'choose', 'menu', 'scroll']).describe(
    'apps: list the apps. open: open an app and read its window. read: read the window again. press: press an element. type: replace the text of a field. choose: pick an option of a popup. menu: choose from the menu bar. scroll: scroll the window or an element.',
  ),
  app: z.string().min(1).optional().describe('Name of the app, for open.'),
  n: z.number().int().positive().optional().describe('Number of the element, for press, type, choose and scroll.'),
  text: z.string().max(20_000).optional().describe('The text to type, or the option to choose.'),
  path: z.array(z.string().min(1)).max(5).optional().describe('For menu, such as ["File", "Save"].'),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  amount: z.number().min(1).max(100).optional().describe('Lines to scroll.'),
  important: z.boolean().optional().describe('True when this sends, pays, buys, deletes, installs or signs in, or cannot be undone.'),
});

export const computerTool: OrchestratorTool<typeof ComputerSchema> = {
  id: 'computer',
  schema: ComputerSchema,
  toInvocation: (args) => ({ action: 'execute', resourceType: 'app', input: args }),
  execute: runComputerCall,
};
