import { describe, expect, it } from 'vitest';
import { isRiskyPress, isSecretField, refusedApp } from './computer-rules.js';
import type { ComputerView } from './computer.js';

const view = (texts: string[] = [], part: Partial<ComputerView> = {}): ComputerView => ({
  window: 'Parcel Desk', dialog: false, cut: false, menus: [], language: 'en',
  controls: texts.map((name, n) => ({ n, role: 'text', name, value: '', state: '' })),
  ...part,
});

describe('which presses need a yes', () => {
  it.each([
    'Send', 'Pay now', 'Buy label', 'Place order', 'Delete', 'Move to Trash', "Don't Save", 'Don’t Save', 'Install', 'Sign in', 'Log out', 'Update All', 'Share…',
    'Löschen', 'Jetzt kaufen', 'Absenden', 'Anmelden', 'Supprimer', 'Envoyer', 'Eliminar', 'Comprar ahora', 'Invia', 'Verwijderen', 'Enviar',
    // Nobody can tell what these do.
    '', '✈︎', '发送', 'Отправить',
  ])('asks before "%s"', (label) => expect(isRiskyPress([label], view())).toBe(true));

  it.each(['New label', 'Save', 'Cancel', 'Search', 'Show details', 'Done', 'OK', 'Bold'])('does not ask before "%s"', (label) =>
    expect(isRiskyPress([label], view())).toBe(false));

  it('reads the window when the label says nothing', () => {
    expect(isRiskyPress(['OK'], view(['Delete all items?'], { dialog: true }))).toBe(true);
    expect(isRiskyPress(['Continue'], view(['Total €6.40']))).toBe(true);
    expect(isRiskyPress(['Keep it'], view(['Erase this disk?'], { dialog: true }))).toBe(true);
    expect(isRiskyPress(['Yes'], view([], { window: 'Send message' }))).toBe(true);
    expect(isRiskyPress(['Cancel'], view(['Delete all items?'], { dialog: true }))).toBe(false);
    expect(isRiskyPress(['Cancel'], view(['Cancel your plan?'], { dialog: true }))).toBe(true);
  });

  it('asks each time in a language that it does not know', () => {
    expect(isRiskyPress(['Tallenna'], view([], { language: 'fi' }))).toBe(true);
  });
});

it('refuses apps by their identifier', () => {
  for (const id of ['com.apple.Terminal', 'com.googlecode.iterm2', 'com.microsoft.VSCode', 'com.apple.finder', 'com.apple.systempreferences', 'com.apple.ScriptEditor2', 'com.apple.Automator', 'com.apple.shortcuts', 'com.apple.keychainaccess', 'com.1password.1password', 'com.google.Chrome', 'com.google.Chrome.app.abc', 'com.apple.Safari', 'com.apple.SecurityAgent', 'ai.ujima.computer', '']) {
    expect(refusedApp(id, false), id).toBeTruthy();
  }
  expect(refusedApp('com.apple.Notes', true)).toBeUndefined();
  expect(refusedApp('ru.keepcoder.Telegram', false)).toBeUndefined();
  expect(refusedApp('ru.keepcoder.Telegram', true)).toBeTruthy();
});

it('knows fields for secrets', () => {
  const field = (name: string, value = '') => ({ n: 1, role: 'edit', name, value, state: '' });
  for (const secret of [field('Anything', '(password)'), field('Password'), field('CVV'), field('Security code'), field('Kennwort')]) expect(isSecretField(secret), secret.name).toBe(true);
  for (const open of [field('Pinned note'), field('Weight, kg'), field('Passenger')]) expect(isSecretField(open), open.name).toBe(false);
});
