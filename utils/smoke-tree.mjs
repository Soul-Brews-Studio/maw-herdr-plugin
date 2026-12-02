// maw herdr tree: the grouping and the drawing, on a fixed listing. No herdr needed.
import { buildTree, displayLabel, renderTree } from '../src/cli/mod.cmdTree.mjs';

let failed = 0;
const check = (label, ok, got) => { if (ok) console.log(`ok: ${label}`); else { failed++; console.error(`FAIL: ${label}${got === undefined ? '' : `\n  got: ${JSON.stringify(got)}`}`); } };

const listing = {
  workspaces: [
    { session: 'beta', id: 'w2', label: 'api', status: 'working', panes: 2, agents: 1, checkout: '/r/api' },
    { session: 'alpha', id: 'w1', label: 'ทดสอบ', status: 'idle', panes: 1, agents: 0, checkout: '/r/thai-folder' },
    { session: 'beta', id: 'w10', label: 'web', status: 'blocked', panes: 1, agents: 1, checkout: '/r/web' },
    { session: 'beta', id: 'w3', label: 'shell', status: 'done', panes: 1, agents: 0, checkout: '/home/x' },
  ],
  worktrees: [
    { repo: 'api', branch: 'main', linked: false, path: '/r/api', workspaces: [{ session: 'beta', id: 'w2' }] },
    { repo: 'api', branch: 'feat/x', linked: true, path: '/r/api.wt', workspaces: [{ session: 'beta', id: 'w2' }] },
    { repo: 'web', branch: 'main', linked: false, path: '/r/web', workspaces: [{ session: 'beta', id: 'w10' }] },
    // same workspace id in another session must not attach here
    { repo: 'other', branch: 'main', linked: false, path: '/r/other', workspaces: [{ session: 'alpha', id: 'w2' }] },
    { repo: 'cold', branch: 'main', linked: false, path: '/r/cold', workspaces: [] },
  ],
};

const all = buildTree(listing);
check('sessions keep first-seen order', all.map(s => s.session).join(',') === 'beta,alpha', all.map(s => s.session));
check('workspaces keep listing order', all[0].workspaces.map(w => w.id).join(',') === 'w2,w10,w3', all[0].workspaces.map(w => w.id));
check('worktrees hang by session and id', all[0].workspaces[0].worktrees.length === 2 && all[1].workspaces[0].worktrees.length === 0, all);
check('a non-ASCII label falls back to the folder name', all[1].workspaces[0].label === 'thai-folder', all[1].workspaces[0].label);
check('an ASCII label is kept', displayLabel('wt/x-1', '/r/y') === 'wt/x-1');
check('no checkout keeps the label', displayLabel('ทดสอบ', null) === 'ทดสอบ');

const expected = [
  'beta',
  '├── w2   [*] api  2 panes · 1 agent',
  '│   ├── api (main)',
  '│   └── api (feat/x)  linked worktree',
  '├── w10  [!] web  1 pane · 1 agent',
  '│   └── web (main)',
  '└── w3   shell    1 pane · 0 agents',
  'alpha',
  '└── w1  thai-folder  1 pane · 0 agents',
];
const lines = renderTree(all);
check('the drawing', lines.join('\n') === expected.join('\n'), lines);

const one = buildTree(listing, { session: 'alpha' });
check('--session keeps one session', one.length === 1 && one[0].session === 'alpha', one.map(s => s.session));
check('an unknown session is empty', buildTree(listing, { session: 'nope' }).length === 0);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('PASS smoke-tree');
