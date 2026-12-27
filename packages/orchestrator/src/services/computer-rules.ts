import type { ComputerControl, ComputerView } from './computer.js';

/** Apps that no agent may use, by the start of their bundle identifier. A name could be faked. */
const REFUSED: Record<string, string[]> = {
  'is a part of Ujima, or of the lock of this Mac': ['ai.ujima', 'com.apple.loginwindow', 'com.apple.securityagent'],
  'keeps passwords': [
    'com.apple.keychainaccess', 'com.apple.passwords', 'com.1password', 'com.agilebits', 'com.bitwarden', 'com.lastpass', 'com.dashlane', 'com.nordpass', 'com.nordsec.nordpass',
    'me.proton.pass', 'org.keepassxc', 'com.keepassium', 'in.sinew.enpass', 'com.keepersecurity', 'com.callpod.keeper', 'com.markmcguill.strongbox', 'com.yubico', 'com.authy',
  ],
};
/** Terminals, editors, browsers, assistants and the tools of macOS. An agent that may use one can do everything there, so single presses need no question. */
const POWERFUL = [
  'com.apple.finder', 'com.apple.systempreferences', 'com.apple.systemsettings', 'com.apple.preference', 'com.apple.dock', 'com.apple.controlcenter',
  'com.apple.notificationcenter', 'com.apple.systemuiserver', 'com.apple.coreservices', 'com.apple.installer', 'com.apple.diskutility',
  'com.apple.activitymonitor', 'com.apple.console', 'com.apple.migrateassistant', 'com.apple.screensharing', 'com.apple.remotedesktop',
  'com.apple.directoryutility', 'com.apple.usernotificationcenter', 'com.apple.appstore', 'com.apple.bluetoothfileexchange', 'com.apple.airport',
  'com.teamviewer', 'com.philandro.anydesk', 'com.microsoft.rdc', 'com.realvnc',
  'com.apple.terminal', 'com.googlecode.iterm2', 'dev.warp', 'com.mitchellh.ghostty', 'net.kovidgoyal.kitty', 'org.alacritty', 'io.alacritty',
  'com.github.wez', 'co.zeit.hyper', 'org.tabby', 'com.raphaelamorim.rio', 'com.termius', 'com.microsoft.vscode', 'com.visualstudio.code',
  'com.vscodium', 'com.todesktop.', 'com.exafunction', 'com.apple.dt.', 'com.jetbrains.', 'com.google.android.studio', 'dev.zed', 'com.sublimetext',
  'com.sublimemerge', 'com.barebones', 'com.panic.nova', 'org.vim', 'org.gnu.emacs', 'com.neovide', 'com.macromates', 'com.coteditor',
  'abnerworks.typora', 'com.github.githubclient', 'com.docker', 'com.postmanlabs', 'com.apple.scripteditor', 'com.apple.automator',
  'com.apple.shortcuts', 'com.hammerspoon', 'com.stairways.keyboardmaestro', 'org.pqrs.karabiner', 'com.runningwithcrayons.alfred', 'com.raycast',
  'com.apple.spotlight', 'com.apple.safari', 'com.google.chrome', 'org.chromium', 'org.mozilla', 'com.microsoft.edgemac', 'com.brave',
  'company.thebrowser', 'com.operasoftware', 'com.vivaldi', 'com.kagi', 'com.duckduckgo', 'app.zen-browser', 'net.waterfox', 'org.torproject',
  'com.sigmaos', 'com.pushplaylabs.sidekick', 'com.anthropic', 'com.openai', 'ai.perplexity', 'com.electron.ollama', 'com.t3tools',
];
const TELEGRAM = ['ru.keepcoder.telegram', 'org.telegram.desktop', 'com.tdesktop.telegram'];

/** Why no agent may use this app, or nothing when an agent may ask for it. */
export function refusedApp(bundleId: string, answersThroughTelegram: boolean): string | undefined {
  const id = bundleId.toLowerCase();
  if (!id) return 'is unknown to macOS';
  if (answersThroughTelegram && TELEGRAM.some((prefix) => id.startsWith(prefix))) return 'is where you answer the questions of agents';
  return Object.keys(REFUSED).find((why) => REFUSED[why]?.some((prefix) => id.startsWith(prefix)));
}

/** Whether work in this app can reach everything else, because it can run commands or open any page. */
export function isPowerful(bundleId: string): boolean {
  return POWERFUL.some((prefix) => bundleId.toLowerCase().startsWith(prefix));
}

/** Ujima itself, in a browser or in the browser of an assistant. */
export function showsUjima({ window, controls }: ComputerView): boolean {
  return [window, ...controls.filter(({ role }) => role === 'page').map(({ name }) => name)].some((title) => /^Ujima Agents( [—-]|$)/.test(title));
}

/** The web address in a text, or nothing for a file. Browsers leave out "https://" in what they show. */
export function webAddress(text: string): URL | undefined {
  const address = text.trim();
  if (!address || /^[/~]|\s/.test(address)) return undefined;
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`;
  const url = URL.canParse(full) ? new URL(full) : undefined;
  return url && /^https?:$/.test(url.protocol) && (url.hostname.includes('.') || url.hostname === 'localhost') ? url : undefined;
}

// Only browsers have a location bar. An arbitrary URL field in a document must never be used for navigation.
export const isBrowser = (id: string) => /^(?:com\.(?:google\.chrome|apple\.safari|microsoft\.edgemac|brave\.browser|operasoftware\.opera|vivaldi\.vivaldi|kagi\.kagimacOS|duckduckgo\.macos\.browser)|org\.(?:mozilla\.firefox|chromium\.chromium)|company\.thebrowser\.browser)(?:\.|$)/i.test(id);

const site = ({ host }: URL) => host.replace(/^www\./, '');
/** The address field of a browser, when its page is of the same site as `url`. */
export function addressField({ controls }: ComputerView, url: URL): ComputerControl | undefined {
  const page = controls.findIndex(({ role }) => role === 'page');
  const field = controls.find((item, index) =>
    (item.role === 'edit' || item.role === 'combobox') &&
    (item.inPage === false || (item.inPage === undefined && (page < 0 || index < page))) &&
    (/^(address and search bar|address bar|search or enter website name|smart search field|search with .+ or enter address)$/i.test(item.name) ||
      (item.inPage === false && !!webAddress(item.value) && webAddress(item.value)?.href === webAddress(controls[page]?.value ?? '')?.href)));
  if (!field) return;
  const current = webAddress(field.value);
  if (current) return site(current) === site(url) ? field : undefined;
  // Reuse an untouched new tab, never replace a person's partially typed address.
  if (!field.value && /^(?:chrome|edge|brave):\/\/newtab(?:-page)?\/?$|^chrome:\/\/new-tab-page\/?$|^about:(?:blank|newtab)$/.test(controls[page]?.value ?? '')) return field;
}

/** The other tabs whose title has a word of this address, best ones first. More than two are not worth the time. */
export function tabsFor({ controls }: ComputerView, url: URL): ComputerControl[] {
  const wanted = new Set([...url.hostname.split('.').slice(0, -1), ...url.pathname.split(/[^a-z0-9]+/i)].map((word) => word.toLowerCase()).filter((word) => word.length > 2 && word !== 'www'));
  return controls
    .filter(({ role, state, inPage }) => role === 'radio' && inPage !== true && !state.includes('selected'))
    .map((tab) => ({ tab, hits: new Set(words(tab.name).filter((word) => wanted.has(word))).size }))
    .filter(({ hits }) => hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 2)
    .map(({ tab }) => tab);
}

const words = (text: string) => plain(text).replace(/\.app$/, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The apps that a person can mean with a name, best ones only: "t3 code" finds "T3 Code (Beta)". */
export function findApps<T extends { name: string; bundleId: string; pid?: number }>(apps: T[], wanted: string): T[] {
  const asked = words(wanted);
  const joined = asked.join('');
  const distance = ({ name, bundleId }: T) => {
    const full = words(name);
    if (bundleId === wanted || full.join('') === joined) return 0;
    if (words(name.replace(/\(.*?\)/g, '')).join('') === joined) return 1;
    if (full.join('').startsWith(joined)) return 2;
    if (asked.every((word) => full.includes(word))) return 3;
    // "the Notes app", and the English name of an app on a Mac in another language.
    if (full.length && full.every((word) => asked.includes(word))) return 4;
    return words(bundleId.split('.').at(-1) ?? '').join('') === joined ? 5 : Infinity;
  };
  if (!joined) return [];
  const ranked = apps.map((app) => ({ app, rank: distance(app) })).filter(({ rank }) => rank < Infinity);
  const best = Math.min(...ranked.map(({ rank }) => rank));
  const found = ranked.filter(({ rank }) => rank === best).map(({ app }) => app);
  const running = found.filter(({ pid }) => pid);
  return running.length === 1 ? running : best < 2 ? found.slice(0, 1) : found;
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase();

// The start of a word is enough, so "pay" also finds "payment". Too many questions are better than one too few.
const RISKY = new RegExp(
  '(?<![a-z])(' +
    [
      'send', 'reply', 'forward', 'pay', 'buy', 'purchas', 'order', 'checkout', 'check out', 'subscri', 'unsubscri', 'donat', 'book', 'reserv', 'transfer', 'withdraw', 'deposit', 'trade', 'sell', 'refund', 'charge', 'renew',
      'delet', 'remov', 'eras', 'trash', 'empty', 'discard', "don.t save", 'clear', 'reset', 'format', 'wipe', 'destroy', 'revert', 'restor', 'uninstall', 'install', 'updat', 'upgrad', 'download',
      'run', 'execut', 'submit', 'post', 'publish', 'shar', 'invit', 'upload', 'export', 'print', 'call', 'join', 'leave', 'block', 'report', 'sign', 'log ?in', 'log ?out', 'log ?on', 'log ?off', 'unlock', 'password', 'passcode',
      'allow', 'authori', 'grant', 'accept', 'agree', 'approv', 'confirm', 'trust', 'enabl', 'disabl', 'deactivat', 'cancel ','close account',
      'quit', 'restart', 'shut ?down', 'overwrit', 'replac', 'move to', 'archiv', 'merg', 'deploy', 'cut', 'copy', 'paste', 'dictat', 'record', 'connect', 'sync', 'eject', 'open with', 'open file', 'apply',
      // German
      'verschick', 'antwort', 'weiterleit', 'abonn', 'spend', 'verkauf', 'entfern', 'leer', 'verwerf', 'nicht sichern', 'nicht speichern', 'zurucksetz', 'veroffentlich', 'teilen', 'einlad', 'hochlad', 'herunterlad', 'laden', 'anruf', 'anmeld', 'abmeld', 'erlaub', 'zulass', 'akzept', 'zustimm', 'bestatig', 'beend', 'neu start', 'neustart', 'ausschalt', 'ersetz', 'uberschreib', 'kopier', 'einsetz', 'einfug', 'ausfuhr', 'aktualisier', 'druck', 'ubertrag', 'uberweis', 'freigeb', 'genehmig', 'passwort', 'kennwort',
      // French
      'envoy', 'repond', 'transfer', 'achet', 'command', 'abonn', 'reserv', 'virement', 'vend', 'supprim', 'effac', 'retir', 'vider', 'jeter', 'abandonn', 'ne pas enregistrer', 'reinitialis', 'desinstall', 'mettre a', 'execut', 'soumettre', 'publi', 'partag', 'invit', 'telecharg', 'televers', 'appel', 'connexion', 'connect', 'deconn', 'mot de passe', 'autoris', 'accept', 'confirm', 'valid', 'quitt', 'redemarr', 'eteindre', 'remplac', 'coller', 'copier', 'couper', 'imprim', 'regler', 'payer',
      // Spanish and Portuguese
      'envi', 'mand', 'respond', 'reenvi', 'pagar', 'pago', 'pague', 'compr', 'pedi', 'suscri', 'assin', 'donar', 'doar', 'vend', 'elimin', 'borr', 'exclu', 'apag', 'quitar', 'vaci', 'esvazi', 'descart', 'no guardar', 'nao salvar', 'restablec', 'redefin', 'desinstal', 'instal', 'actualiz', 'atualiz', 'ejecut', 'public', 'compart', 'convid', 'subir', 'carreg', 'descarg', 'baixar', 'llam', 'ligar', 'inici', 'entrar', 'sair', 'salir', 'cerrar sesion', 'contrasena', 'senha', 'permit', 'autoriz', 'acept', 'aceit', 'confirm', 'aprob', 'aprov', 'reinici', 'reemplaz', 'substitu', 'sobrescri', 'copi', 'peg', 'colar', 'cort', 'imprim',
      // Italian
      'invi', 'rispond', 'inoltr', 'paga', 'acquist', 'ordin', 'abbon', 'prenot', 'bonific', 'trasfer', 'rimuov', 'cancell', 'svuot', 'scart', 'non salvare', 'ripristin', 'disinstall', 'install', 'aggiorn', 'esegu', 'pubblic', 'condivid', 'caric', 'scaric', 'chiam', 'acced', 'esci', 'consent', 'accett', 'conferm', 'approv', 'riavvi', 'sostitu', 'incoll', 'tagli', 'stamp',
      // Dutch
      'verzend', 'verstur', 'stuur', 'beantwoord', 'doorstur', 'betaal', 'betal', 'koop', 'kopen', 'abonn', 'doneer', 'verwijder', 'wis', 'leeg', 'weggooi', 'niet bewaren', 'herstel', 'installeer', 'bijwerk', 'uitvoer', 'indien', 'plaats', 'publiceer', 'deel', 'delen', 'uitnodig', 'bellen', 'inlog', 'uitlog', 'aanmeld', 'afmeld', 'wachtwoord', 'toestaan', 'sta toe', 'accepteer', 'akkoord', 'bevestig', 'goedkeur', 'stop', 'herstart', 'vervang', 'plak', 'knip',
    ].join('|') +
    // German and Dutch write words together, so these count anywhere in a word.
    ')|senden|loschen|kauf|zahl|bestell|buchen|bezahl|installier|verzenden|betalen|bestel',
);

/** These say nothing alone, so the text of the window decides. */
const UNCLEAR = /^(ok(ay)?|yes|continue|next|done|finish|proceed|enter|go|start|ja|weiter|fertig|oui|continuer|suivant|termin\w*|si|sim|continu\w*|siguiente|listo|hecho|seguinte|concluir?|avanti|fine|volgende|gereed|klaar|doorgaan)\b/;
const HARMLESS = /^(cancel|close window|minimize window|zoom window|back|abbrechen|zuruck|annuler|retour|cancelar|atras|voltar|annulla|indietro|annuleer|terug)$/;
/** An amount of money. */
export const MONEY = /[€$£¥]|\b(eur|usd|gbp|chf)\b/i;
/** Languages that the words above cover. */
const LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl'];

/** True when a person must say yes to this press first: it may send, pay, delete, install or sign in, or nobody can tell. */
export function isRiskyPress(labels: readonly string[], view: ComputerView): boolean {
  const names = labels.map((label) => plain(label).trim());
  const last = names.at(-1) ?? '';
  // "Cancel" under "Cancel the order?" is not the harmless one.
  if (HARMLESS.test(last)) return view.controls.some(({ name }) => plain(name).trim() !== last && plain(name).includes(last));
  if (!LANGUAGES.includes(view.language.toLowerCase().replace(/[-_].*/, ''))) return true;
  if (names.some((name) => !/[a-z0-9]/.test(name) || /[^\p{Script=Latin}\p{Script=Common}]/u.test(name))) return true;
  if ([...names, plain(view.window)].some((text) => RISKY.test(text))) return true;
  if (!view.dialog && !UNCLEAR.test(last)) return false;
  const texts = view.controls.filter(({ role }) => ['text', 'heading', 'group', 'link'].includes(role)).map(({ name }) => plain(name));
  return texts.some((text) => RISKY.test(text) || MONEY.test(text));
}

/** Fields that hold a secret although the app does not say so. */
export function isSecretField(control: ComputerControl): boolean {
  return (
    control.value === '(password)' ||
    /(?<![a-z])(pass(word|code|phrase|wort)|kennwort|mot de passe|contrasena|senha|wachtwoord|pin|puk|cvv|cvc|card (number|no)|kartennummer|security code|verification code|one.time|2fa|otp|secret|api key|recovery|private key|seed phrase|iban|social security)(?![a-z])/.test(plain(control.name))
  );
}
