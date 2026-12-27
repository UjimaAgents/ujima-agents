import { describe, expect, it } from 'vitest';
import { addressField, findApps, isPowerful, isRiskyPress, isSecretField, refusedApp, showsUjima, tabsFor, webAddress } from './computer-rules.js';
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

it('refuses only what keeps passwords and what belongs to Ujima or the lock, by the identifier', () => {
  for (const id of ['com.apple.keychainaccess', 'com.1password.1password', 'com.apple.SecurityAgent', 'ai.ujima.computer', '']) expect(refusedApp(id, false), id).toBeTruthy();
  for (const id of ['com.apple.Terminal', 'com.microsoft.VSCode', 'com.google.Chrome', 'com.apple.finder', 'com.apple.systempreferences', 'com.t3tools.t3code', 'com.apple.Notes']) {
    expect(refusedApp(id, true), id).toBeUndefined();
  }
  expect(refusedApp('ru.keepcoder.Telegram', false)).toBeUndefined();
  expect(refusedApp('ru.keepcoder.Telegram', true)).toBeTruthy();
});

it('knows the apps where one yes covers more than the app', () => {
  for (const id of ['com.apple.Terminal', 'com.microsoft.VSCode', 'com.google.Chrome', 'com.apple.finder', 'com.t3tools.t3code']) expect(isPowerful(id), id).toBe(true);
  for (const id of ['com.apple.Notes', 'com.microsoft.Word']) expect(isPowerful(id), id).toBe(false);
});

it('knows the window of Ujima itself', () => {
  expect(showsUjima(view([], { window: 'Ujima Agents - general' }))).toBe(true);
  expect(showsUjima(view([], { window: 'T3 Code', controls: [{ n: 1, role: 'page', name: 'Ujima Agents', value: '', state: '' }] }))).toBe(true);
  expect(showsUjima(view(['Ujima Agents'], { window: 'Notes' }))).toBe(false);
});

it('finds an app by the name that a person uses', () => {
  const app = (name: string, bundleId = `com.example.${name}`, pid?: number) => ({ name, bundleId, pid });
  const apps = [
    app('T3 Code (Beta)', 'com.t3tools.t3code'), app('Microsoft Word'), app('Microsoft Excel'), app('Notizen', 'com.apple.Notes'),
    app('WhatsApp'), app('Code'), app('Numbers'), app('微信', 'com.tencent.xinWeChat'),
  ];
  const found = (wanted: string, among = apps) => findApps(among, wanted).map(({ name }) => name);
  expect(found('t3 code')).toEqual(['T3 Code (Beta)']);
  expect(found('T3Code')).toEqual(['T3 Code (Beta)']);
  expect(found('t3')).toEqual(['T3 Code (Beta)']);
  expect(found('code')).toEqual(['Code']);
  expect(found('word')).toEqual(['Microsoft Word']);
  expect(found('whats app')).toEqual(['WhatsApp']);
  expect(found('the Numbers app')).toEqual(['Numbers']);
  expect(found('notes')).toEqual(['Notizen']);
  expect(found('微信')).toEqual(['微信']);
  expect(found('microsoft')).toEqual(['Microsoft Word', 'Microsoft Excel']);
  expect(found('microsoft', [...apps, app('Microsoft Teams', 'com.microsoft.teams', 5)])).toEqual(['Microsoft Teams']);
  expect(found('photoshop')).toEqual([]);
  expect(found('...')).toEqual([]);
});

it('knows fields for secrets', () => {
  const field = (name: string, value = '') => ({ n: 1, role: 'edit', name, value, state: '' });
  for (const secret of [field('Anything', '(password)'), field('Password'), field('CVV'), field('Security code'), field('Kennwort')]) expect(isSecretField(secret), secret.name).toBe(true);
  for (const open of [field('Pinned note'), field('Weight, kg'), field('Passenger')]) expect(isSecretField(open), open.name).toBe(false);
});

describe('web addresses in a browser', () => {
  const item = (role: string, name: string, value = '', state = '') => ({ n: 1, role, name, value, state });
  const view = (...controls: ReturnType<typeof item>[]) => ({ window: 'Chrome', dialog: false, cut: false, menus: [], language: 'en', controls });
  const url = webAddress('https://play.google.com/console/u/0/app') as URL;

  it('knows an address from a file', () => {
    expect(['example.com', 'http://localhost:3000/a'].map((text) => webAddress(text)?.host)).toEqual(['example.com', 'localhost:3000']);
    expect(['/tmp/a.pdf', '~/a.txt', 'two words.com', 'file:///tmp/a', ''].map(webAddress)).toEqual(Array(5).fill(undefined));
  });
  it('finds the address field only while it shows the same site', () => {
    const field = item('edit', 'Address and search bar', 'play.google.com/console/developers');
    expect(addressField(view(field, item('page', 'Play Console')), url)).toBe(field);
    expect(addressField(view(item('edit', 'Address and search bar', 'mail.google.com/mail'), item('page', 'Inbox'), item('edit', 'Link', 'play.google.com')), url)).toBeUndefined();
  });
  it('reuses a blank browser tab and never navigates through controls on a web page', () => {
    const field = item('edit', 'Address and search bar');
    expect(addressField(view(field, item('page', 'New tab', 'chrome://new-tab-page/')), url)).toBe(field);
    const fake = { ...field, value: 'play.google.com', inPage: true };
    const option = { ...item('radio', 'Play Console'), inPage: true };
    expect(addressField(view(fake), url)).toBeUndefined();
    expect(tabsFor(view(option), url)).toEqual([]);
  });
  it('looks through the tabs that fit best, never the one in front', () => {
    const tabs = [item('radio', 'Google Docs'), item('radio', 'News'), item('radio', 'App - Google Play Console'), item('radio', 'Play Console', '', 'on, selected')];
    expect(tabsFor(view(...tabs), url)).toEqual([tabs[2], tabs[0]]);
  });
});
