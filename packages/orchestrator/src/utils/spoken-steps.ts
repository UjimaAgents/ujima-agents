type Args = Record<string, unknown>;

const STEPS: Record<string, string> = {
  shell: 'running a command',
  grep: 'searching the files',
  glob: 'searching the files',
  ls: 'looking at the files',
  web_search: 'searching the web',
  download: 'downloading a file',
  mcp: 'using a connected app',
  schedule: 'changing the schedule',
  'agent.delegate': 'asking a colleague for help',
  'skill.read': 'reading a skill',
  'channel.read': 'reading the chat',
  'channel.recall': 'reading the chat',
};
/** What people hear or see anyway, or what is no work. */
const SILENT = /^(question|goal|channel|message|memory)\./;

/**
 * One step of an agent in words for its voice, such as "opening Google Chrome". What the agent typed, ran or got back
 * can be private, so it is never part of them.
 */
export function spokenStep(tool: string, args: Args): string | undefined {
  if (tool === 'computer') return computerStep(args);
  if (tool === 'view') return `reading ${fileOf(args)}`;
  if (tool === 'write' || tool === 'edit' || tool === 'multiedit') return `changing ${fileOf(args)}`;
  if (tool === 'fetch') return `reading ${siteOf(args.url) ?? 'a web page'}`;
  return STEPS[tool] ?? (SILENT.test(tool) ? undefined : 'using a tool');
}

function computerStep({ action, app: name, target, name: wanted, text, path, then }: Args): string {
  const app = typeof name === 'string' ? name : 'an app';
  const label = (target as { name?: string } | undefined)?.name || wanted;
  const element = label ? `“${String(label)}” in ${app}` : `something in ${app}`;
  const more = Array.isArray(then) ? then.length : 0;
  const words = () => {
    switch (action) {
      case 'apps':
        return 'looking for an app';
      case 'open': {
        const site = siteOf(text);
        return `opening ${site ? `${site} in ` : ''}${app}`;
      }
      case 'wait':
        return `waiting for ${app}`;
      case 'screenshot':
        return `taking a picture of ${app}`;
      case 'press':
        return `pressing ${element}`;
      case 'click':
        return `clicking ${element}`;
      case 'drag':
        return `dragging ${element}`;
      case 'type':
        return `typing into ${element}`;
      case 'choose':
        return `choosing an option of ${element}`;
      case 'key':
        return `pressing a key in ${app}`;
      case 'menu':
        return `choosing ${Array.isArray(path) ? path.join(', ') : 'an item'} in the menu of ${app}`;
      case 'scroll':
        return `scrolling in ${app}`;
      default:
        return `reading ${app}`;
    }
  };
  return `${words()}${more ? `, and ${more} more ${more === 1 ? 'step' : 'steps'}` : ''}`;
}

/** Only the site: the rest of an address can hold a key. */
const siteOf = (address: unknown) => /^(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,})(?:[/?#:]|$)/i.exec(String(address ?? ''))?.[1];

const fileOf = ({ resourcePath, path }: Args) => String(resourcePath ?? path ?? '').split('/').at(-1) || 'a file';
