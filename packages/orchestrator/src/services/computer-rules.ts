import type { ComputerControl, ComputerView } from './computer.js';

/** Apps that no agent may see or use, by the start of their bundle identifier. A name could be faked. */
const REFUSED: Record<string, string[]> = {
  'can run commands': [
    'com.apple.terminal', 'com.googlecode.iterm2', 'dev.warp', 'com.mitchellh.ghostty', 'net.kovidgoyal.kitty', 'org.alacritty', 'io.alacritty',
    'com.github.wez', 'co.zeit.hyper', 'org.tabby', 'com.raphaelamorim.rio', 'com.termius',
    'com.microsoft.vscode', 'com.visualstudio.code', 'com.vscodium', 'com.todesktop.', 'com.exafunction', 'com.apple.dt.', 'com.jetbrains.',
    'com.google.android.studio', 'dev.zed', 'com.sublimetext', 'com.sublimemerge', 'com.barebones', 'com.panic.nova', 'org.vim', 'org.gnu.emacs', 'com.neovide',
    'com.macromates', 'com.coteditor', 'abnerworks.typora', 'com.github.githubclient', 'com.docker', 'com.postmanlabs',
    'com.apple.scripteditor', 'com.apple.automator', 'com.apple.shortcuts', 'com.hammerspoon', 'com.stairways.keyboardmaestro', 'org.pqrs.karabiner',
    'com.runningwithcrayons.alfred', 'com.raycast', 'com.apple.spotlight',
  ],
  'controls this computer': [
    'com.apple.finder', 'com.apple.systempreferences', 'com.apple.systemsettings', 'com.apple.preference', 'com.apple.dock', 'com.apple.controlcenter',
    'com.apple.notificationcenter', 'com.apple.systemuiserver', 'com.apple.loginwindow', 'com.apple.securityagent', 'com.apple.coreservices', 'com.apple.installer',
    'com.apple.diskutility', 'com.apple.activitymonitor', 'com.apple.console', 'com.apple.migrateassistant', 'com.apple.screensharing', 'com.apple.remotedesktop',
    'com.apple.directoryutility', 'com.apple.usernotificationcenter', 'com.apple.appstore', 'com.apple.bluetoothfileexchange', 'com.apple.airport',
    'com.teamviewer', 'com.philandro.anydesk', 'com.microsoft.rdc', 'com.realvnc',
  ],
  'keeps passwords': [
    'com.apple.keychainaccess', 'com.apple.passwords', 'com.1password', 'com.agilebits', 'com.bitwarden', 'com.lastpass', 'com.dashlane', 'com.nordpass', 'com.nordsec.nordpass',
    'me.proton.pass', 'org.keepassxc', 'com.keepassium', 'in.sinew.enpass', 'com.keepersecurity', 'com.callpod.keeper', 'com.markmcguill.strongbox', 'com.yubico', 'com.authy',
  ],
  'is a browser, and agents have other tools for web pages': [
    'com.apple.safari', 'com.google.chrome', 'org.chromium', 'org.mozilla', 'com.microsoft.edgemac', 'com.brave', 'company.thebrowser', 'com.operasoftware', 'com.vivaldi',
    'com.kagi', 'com.duckduckgo', 'app.zen-browser', 'net.waterfox', 'org.torproject', 'com.sigmaos', 'com.pushplaylabs.sidekick',
  ],
  'is an assistant that acts for the person': ['ai.ujima', 'com.anthropic', 'com.openai', 'ai.perplexity', 'com.electron.ollama', 'com.t3tools'],
};
const TELEGRAM = ['ru.keepcoder.telegram', 'org.telegram.desktop', 'com.tdesktop.telegram'];

/** Why no agent may use this app, or nothing when an agent may ask for it. */
export function refusedApp(bundleId: string, answersThroughTelegram: boolean): string | undefined {
  const id = bundleId.toLowerCase();
  if (!id) return 'is unknown to macOS';
  if (answersThroughTelegram && TELEGRAM.some((prefix) => id.startsWith(prefix))) return 'is where you answer the questions of agents';
  return Object.keys(REFUSED).find((why) => REFUSED[why]?.some((prefix) => id.startsWith(prefix)));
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
