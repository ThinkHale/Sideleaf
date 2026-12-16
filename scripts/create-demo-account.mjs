// Creates the demo account App Review signs in with, and fills it with made-up
// sample meetings. The password is typed with hidden input by the person
// running this, sent over TLS, and never printed or saved.
//
//   node scripts/create-demo-account.mjs [email] [origin]
//
// Running it again with the same email and password adds only what is missing.
// Saving notes needs the current Terms accepted, so it shows them and asks.
import { createHash } from 'node:crypto';
import { emitKeypressEvents } from 'node:readline';
import { createInterface } from 'node:readline/promises';

const email = process.argv[2] || 'appreview@lazychaos.com';
const origin = new URL(process.argv[3] || 'https://d2sjczbf2z4804.cloudfront.net').origin;
if (!process.stdin.isTTY) {
  console.error('Run this in an interactive terminal so the password can be typed.');
  process.exit(1);
}

function askHidden(question) {
  process.stdout.write(question);
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let input = '';
    function listener(text, key) {
      if (key?.ctrl && key.name === 'c') process.exit(130);
      if (key?.name === 'return' || key?.name === 'enter') {
        process.stdin.removeListener('keypress', listener);
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write('\n');
        resolve(input);
      } else if (key?.name === 'backspace') input = input.slice(0, -1);
      else if (text && !key?.ctrl && !key?.meta) input += text;
    }
    process.stdin.on('keypress', listener);
  });
}

// The same names always give the same ids, so a second run repeats nothing.
function id(name) {
  const hex = createHash('sha256').update(`${origin}|${email}|${name}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

let token;
async function call(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${origin}/api/${path}`, {
    method,
    headers: {
      origin,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  token = response.headers.get('set-auth-token') || token;
  return {
    ok: response.ok,
    status: response.status,
    data: await response.json().catch(() => null),
  };
}
function fail(step, result) {
  console.error(
    `${step} did not complete (${result.status}). ${result.data?.message || result.data?.error || ''}`,
  );
  process.exit(1);
}

const meetings = [
  {
    key: 'website-refresh',
    title: 'Harbor Bakery: website refresh',
    preparation: {
      type: 'Client meeting',
      participants: 'Dana (owner), Priya (designer)',
      outcome: 'Agree on the pages to launch first and who supplies the photos.',
      agenda: 'What customers ask for\nPages for launch\nPhotos and menu\nNext steps',
      questions: 'What do customers call about most?\nWho updates the menu?',
    },
    blocks: [
      ['heading', 'What we heard'],
      [
        'paragraph',
        'Most calls are about opening hours and custom cakes. Both should be on the first screen.',
      ],
      ['paragraph', 'Dana updates the menu every Monday and wants to do it from a phone.'],
      ['heading', 'Next steps'],
      ['paragraph', 'Priya shares two home page sketches by Thursday.'],
      ['paragraph', 'Dana sends the cake photos and the current menu.'],
    ],
    annotations: [
      ['important', 1, 'opening hours and custom cakes', ''],
      ['action', 4, 'two home page sketches by Thursday', ''],
      ['follow-up', 2, 'wants to do it from a phone', 'Which phone does Dana use for updates?'],
    ],
  },
  {
    key: 'volunteer-training',
    title: 'Volunteer training: front desk',
    preparation: {
      type: 'Training',
      participants: 'Sam (trainer)',
      outcome: 'Be able to open the desk and check in a visitor without help.',
      agenda: 'Opening the desk\nChecking in visitors\nQuestions',
      questions: 'What should I do when the list is out of date?',
    },
    blocks: [
      ['heading', 'Opening the desk'],
      ['paragraph', 'Arrive at 8:45, turn on the tablet, then put out the sign.'],
      ['heading', 'Checking in visitors'],
      [
        'paragraph',
        'Find the name on the list first. If it is missing, call the program lead before printing a badge.',
      ],
    ],
    annotations: [['important', 3, 'call the program lead before printing a badge', '']],
  },
  {
    key: 'garden-planning',
    title: 'Community garden: spring planning',
    preparation: {
      type: 'General',
      participants: 'Alex, Jordan, Lee',
      outcome: 'Choose a planting weekend.',
      agenda: 'Beds and soil\nPlanting weekend\nTools',
      questions: 'Do we have enough gloves?',
    },
    blocks: [
      ['heading', 'Notes'],
      ['paragraph', 'Six beds need new soil. The shed lock sticks and should be replaced.'],
      [
        'paragraph',
        'Planting is set for the second weekend in April, with a rain date one week later.',
      ],
    ],
    annotations: [['action', 1, 'shed lock sticks and should be replaced', '']],
  },
];

function page(meeting, notebookId) {
  const blocks = meeting.blocks.map(([kind, text], index) => ({
    id: id(`${meeting.key}/block/${index}`),
    text,
    kind,
    source: 'personal',
    revision: 1,
    excluded: false,
  }));
  const annotations = meeting.annotations.map(([kind, index, quote, question], position) => {
    const { text, id: blockId } = blocks[index];
    const start = text.indexOf(quote);
    if (start < 0) throw new Error(`Sample text changed: ${quote}`);
    const end = start + quote.length;
    return {
      id: id(`${meeting.key}/annotation/${position}`),
      kind,
      anchor: {
        blockId,
        revision: 1,
        start,
        end,
        quote,
        prefix: text.slice(Math.max(0, start - 32), start),
        suffix: text.slice(end, end + 32),
        resolved: true,
      },
      question,
      state: 'open',
      createdAt: new Date().toISOString(),
    };
  });
  return {
    title: meeting.title,
    notebookId,
    document: {
      schemaVersion: 1,
      blocks,
      ink: [],
      annotations,
      preparation: {
        context: '',
        concerns: '',
        background: '',
        references: '',
        ...meeting.preparation,
      },
      meetingState: 'prepared',
    },
    baseVersion: 0,
    mutationId: id(`${meeting.key}/mutation`),
  };
}

console.log(`Demo account ${email} at ${origin}`);
let password = await askHidden('Choose a password, at least 10 characters. Input stays hidden: ');
if (password.length < 10) {
  console.error('The password needs at least 10 characters.');
  process.exit(1);
}
if ((await askHidden('Type it again: ')) !== password) {
  console.error('The passwords did not match.');
  process.exit(1);
}

const created = await call('auth/sign-up/email', {
  method: 'POST',
  body: { email, password, name: 'Sideleaf Demo' },
});
if (!created.ok) {
  if (
    created.data?.code !== 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' &&
    created.data?.code !== 'USER_ALREADY_EXISTS'
  )
    fail('Creating the account', created);
  const signedIn = await call('auth/sign-in/email', { method: 'POST', body: { email, password } });
  if (!signedIn.ok) fail('The account exists, but signing in', signedIn);
}
password = '';

const legal = await call('legal/status');
if (!legal.ok) fail('Reading the Terms', legal);
if (!legal.data.accepted) {
  const { termsVersion, termsUrl, privacyUrl, recordingLawAcknowledgement } = legal.data.legal;
  console.log(`\nTerms: ${termsUrl}\nPrivacy: ${privacyUrl}\n\n${recordingLawAcknowledgement}\n`);
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await lines.question('Type "accept" to accept both for this account: ');
  lines.close();
  if (answer.trim().toLowerCase() !== 'accept') {
    console.error('Not accepted. The account exists but has no sample meetings yet.');
    process.exit(1);
  }
  const accepted = await call('legal/acceptance', {
    method: 'POST',
    body: { termsVersion, acceptedTerms: true, recordingLawAcknowledged: true },
  });
  if (!accepted.ok) fail('Accepting the Terms', accepted);
}

const notebookId = id('notebook');
const notebook = await call('notebooks', {
  method: 'POST',
  body: { id: notebookId, name: 'Sample meetings' },
});
if (!notebook.ok) fail('Creating the notebook', notebook);
for (const meeting of meetings) {
  const pageId = id(`${meeting.key}/page`);
  if ((await call(`pages/${pageId}`)).ok) continue;
  const saved = await call(`pages/${pageId}`, { method: 'PUT', body: page(meeting, notebookId) });
  if (!saved.ok) fail(`Saving "${meeting.title}"`, saved);
}
await call('auth/sign-out', { method: 'POST', body: {} });
console.log(`Ready: ${email} has ${meetings.length} sample meetings.`);
console.log(
  'Keep the password in your password manager, and enter it in App Store Connect yourself.',
);
