// Preserve existing receipt lookup and proof refresh only. No creation routes or schema initialization.
import {hasRenderDurableStore,queryDurablePostgres} from './render-durable-store.js'
import { createHash, randomUUID } from 'node:crypto'
import {
  createPublicClient, http, custom, defineChain,
  parseAbi, parseAbiItem, isAddress, keccak256, toBytes, verifyMessage, verifyTypedData, hashTypedData,
  type Address, type Hex,
} from 'viem'
import { getPolyWorldcupNewsFeed, polyWorldcupArticleId } from './poly-worldcup-news.js'
const arcChain = defineChain({
  id:             5042,
  name:           'Arc Mainnet',
  nativeCurrency: { decimals: 18, name: 'USD Coin', symbol: 'USDC' },
  rpcUrls:        { default: { http: ['https://rpc.mainnet.arc.io'] } },
})
const arcClient = createPublicClient({
  chain: arcChain,
  transport: http(process.env.PRIVATE_RPC_URL_ARC_MAINNET ?? 'https://rpc.mainnet.arc.io'),
})
const CHECKPOINT_VAULT_ABI = parseAbi([
  'function vaultInfo() view returns (address _sender,address _recipient,address _token,address _relayer,bytes32 _contentId,uint256 _totalAmount,uint256 _releasedAmount,uint256 _refundableAmount,bool _refunded,bool _funded)',
])
type ContentEntry = {
  type: 'text' | 'url' | 'scores' | 'book' | 'video'
  content: string
  durationSeconds?: number
  creator: string
  capRaw: number
  rateRaw: number
  mode: 'unlock' | 'stream'
  title: string
  description: string
  authorName: string
  xHandle: string
  coverImage: string
  category: string
  reviewStatus: 'pending' | 'approved' | 'rejected'
  reviewedAt: number | null
  reviewNote: string
  ts: number
}
type CreatorUnlockEntry = {
  contentId: string
  agentSlug: string
  walletAddress: string
  paymentTransaction: string
  receiptActivityId: string
  ogRootHash?: string
  ogTxHash?: string
  ogExplorer?: string
  ogArchivedAt?: number
  unlockedAt: number
}
type CheckpointUnlockEntry = {
  contentId: string
  walletAddress: string
  vaultAddress: string
  createdAt: number
}
const OFFICIAL_CREATOR_ADDRESS = (
  process.env.CREATOR_OFFICIAL_WALLET
  ?? process.env.DEFAULT_AGENT_WALLET_ADDRESS
  ?? process.env.TREASURY_ADDRESS
  ?? '0x823c31d5e373dd3fa7cad59af05fa45e3858556c'
).trim()
const OFFICIAL_WORLD_CUP_NEWS_URL = (
  process.env.CREATOR_WORLD_CUP_NEWS_URL
  ?? 'https://www.fifa.com/en/tournaments/mens/worldcup/canadamexicousa2026'
).trim()
const SAFE_OFFICIAL_CREATOR = isAddress(OFFICIAL_CREATOR_ADDRESS)
  ? OFFICIAL_CREATOR_ADDRESS
  : '0x823c31d5e373dd3fa7cad59af05fa45e3858556c'
const OFFICIAL_EBOOKS: Array<{
  id: string
  title: string
  description: string
  tag: string
  identifier?: string
  gutenbergId?: string
  coverUrl?: string
  source: string
  previewText: string
}> = [
  {
    id: 'ebook-dracula',
    title: 'Dracula',
    description: 'A gothic horror classic with journals, letters, pursuit, and dread.',
    tag: 'Horror',
    identifier: 'ISBN:9780141439846',
    coverUrl: 'https://covers.openlibrary.org/b/id/13182210-L.jpg',
    source: 'Full reader',
    gutenbergId: '345',
    previewText: '',
  },
  {
    id: 'ebook-pride-and-prejudice',
    title: 'Pride and Prejudice',
    description: 'A sharp romance about love, class, first impressions, and second chances.',
    tag: 'Romance',
    identifier: 'ISBN:9780141439518',
    coverUrl: 'https://covers.openlibrary.org/b/id/14357252-L.jpg',
    source: 'Full reader',
    gutenbergId: '1342',
    previewText: '',
  },
  {
    id: 'ebook-jane-eyre',
    title: 'Jane Eyre',
    description: 'A passionate coming-of-age romance with secrets, independence, and moral tension.',
    tag: 'Love',
    identifier: 'ISBN:9780141441146',
    coverUrl: 'https://covers.openlibrary.org/b/id/12818862-L.jpg',
    source: 'Full reader',
    gutenbergId: '1260',
    previewText: '',
  },
  {
    id: 'ebook-wuthering-heights',
    title: 'Wuthering Heights',
    description: 'A stormy tale of obsession, revenge, and destructive love.',
    tag: 'Drama',
    identifier: 'ISBN:9780141439556',
    coverUrl: 'https://covers.openlibrary.org/b/id/12645111-L.jpg',
    source: 'Full reader',
    gutenbergId: '768',
    previewText: '',
  },
  {
    id: 'ebook-frankenstein',
    title: 'Frankenstein',
    description: 'A tragic science-fiction classic about ambition, creation, and responsibility.',
    tag: 'Sci-Fi',
    identifier: 'ISBN:9780486282114',
    coverUrl: 'https://covers.openlibrary.org/b/id/11238547-L.jpg',
    source: 'Full reader',
    gutenbergId: '84',
    previewText: '',
  },
  {
    id: 'ebook-sherlock-holmes',
    title: 'The Adventures of Sherlock Holmes',
    description: 'Detective stories built for clues, deduction, and chapter-by-chapter reading.',
    tag: 'Mystery',
    identifier: 'ISBN:9780140439076',
    coverUrl: 'https://covers.openlibrary.org/b/id/12767901-L.jpg',
    source: 'Full reader',
    gutenbergId: '1661',
    previewText: '',
  },
  {
    id: 'ebook-dorian-gray',
    title: 'The Picture of Dorian Gray',
    description: 'A dark literary classic about beauty, corruption, and a hidden moral cost.',
    tag: 'Literary',
    identifier: 'ISBN:9780141439570',
    coverUrl: 'https://covers.openlibrary.org/b/id/12614796-L.jpg',
    source: 'Full reader',
    gutenbergId: '174',
    previewText: '',
  },
  {
    id: 'ebook-alice-wonderland',
    title: "Alice's Adventures in Wonderland",
    description: 'A playful fantasy classic with strange scenes, sharp dialogue, and fast movement.',
    tag: 'Fantasy',
    identifier: 'ISBN:9780141439761',
    coverUrl: 'https://covers.openlibrary.org/b/id/10527843-L.jpg',
    source: 'Full reader',
    gutenbergId: '11',
    previewText: '',
  },
  {
    id: 'ebook-time-machine',
    title: 'The Time Machine',
    description: 'A compact science-fiction classic about invention, time, and future worlds.',
    tag: 'Sci-Fi',
    identifier: 'ISBN:9780141439976',
    coverUrl: 'https://covers.openlibrary.org/b/id/8231856-L.jpg',
    source: 'Full reader',
    gutenbergId: '35',
    previewText: '',
  },
  {
    id: 'ebook-frederick-douglass',
    title: 'Narrative of the Life of Frederick Douglass',
    description: 'A true-life public-domain classic about memory, freedom, and human dignity.',
    tag: 'True Life',
    identifier: 'ISBN:9780486284996',
    coverUrl: 'https://covers.openlibrary.org/b/id/8231995-L.jpg',
    source: 'Full reader',
    gutenbergId: '23',
    previewText: '',
  },
]
function titleCover(title: string, tag = 'Trending') {
  const words = title.split(/\s+/).filter(Boolean)
  const lineOne = words.slice(0, 2).join(' ')
  const lineTwo = words.slice(2, 5).join(' ')
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="320" height="480" viewBox="0 0 320 480">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#111827"/>
          <stop offset="0.55" stop-color="#1d4ed8"/>
          <stop offset="1" stop-color="#020617"/>
        </linearGradient>
      </defs>
      <rect width="320" height="480" rx="18" fill="url(#g)"/>
      <rect x="22" y="22" width="276" height="436" rx="14" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
      <text x="36" y="74" fill="#bfdbfe" font-family="Inter, Arial, sans-serif" font-size="18" font-weight="800" letter-spacing="2">${tag.toUpperCase()}</text>
      <text x="36" y="214" fill="#ffffff" font-family="Inter, Arial, sans-serif" font-size="38" font-weight="900">${lineOne}</text>
      <text x="36" y="260" fill="#ffffff" font-family="Inter, Arial, sans-serif" font-size="30" font-weight="800">${lineTwo}</text>
      <text x="36" y="402" fill="#dbeafe" font-family="Inter, Arial, sans-serif" font-size="18" font-weight="800">HashpayStream</text>
      <text x="36" y="428" fill="#93c5fd" font-family="Inter, Arial, sans-serif" font-size="13" font-weight="700" letter-spacing="1.5">CREATOR PREVIEW</text>
    </svg>`
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`
}
function openLibraryCover(identifier?: string, title = 'Book', tag = 'Trending') {
  if (!identifier) return titleCover(title, tag)
  return `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(identifier.replace(/^ISBN:/i, ''))}-L.jpg`
}
const DEVELOPER_TERMINAL_SETUP_ARTICLE = `
<p><em>If you are new to coding, start here.</em> This guide helps you turn one Mac or Windows laptop into a simple building station. You will set up a terminal, GitHub, Claude Code, Codex, and the main hosting tools without needing to understand everything first.</p>
<p>Think of it like setting up a gaming console before playing. You do the boring setup once. After that, every new project becomes much easier.</p>
<h2>The tools in plain English</h2>
<ul>
  <li><strong>Terminal</strong> - the app where you type commands.</li>
  <li><strong>Claude Code</strong> - an AI coding helper that works inside your terminal.</li>
  <li><strong>OpenAI Codex</strong> - a second AI reviewer you can use to check your code.</li>
  <li><strong>GitHub</strong> - the online home where your code is saved.</li>
  <li><strong>Vercel</strong> - a fast place to publish websites and frontends.</li>
  <li><strong>Railway</strong> - useful for APIs, bots, workers, and databases.</li>
  <li><strong>Render</strong> - useful when one app has both frontend and backend.</li>
</ul>
<p>The goal is simple: build, review, save to GitHub, and deploy from one terminal.</p>
<h2>Step 1: Create accounts</h2>
<p>Create these first. Use the same email if you can, because it makes login easier.</p>
<ul>
  <li><a href="https://claude.ai">Claude</a> - use Pro or Max if you want Claude Code through your subscription.</li>
  <li><a href="https://github.com/signup">GitHub</a> - your public builder profile and code storage.</li>
  <li><a href="https://vercel.com/signup">Vercel</a> - sign up with GitHub.</li>
  <li><a href="https://railway.app">Railway</a> - sign up with GitHub.</li>
  <li><a href="https://render.com">Render</a> - sign up with GitHub.</li>
  <li><a href="https://developers.openai.com/codex">OpenAI Codex</a> - add this when you want a second code audit.</li>
</ul>
<h2>Step 2: Install a code editor</h2>
<p>Install <a href="https://code.visualstudio.com">VS Code</a>. It is free and works everywhere. You can try <a href="https://cursor.com">Cursor</a> later, but VS Code is enough to start.</p>
<h2>Step 3: Open your terminal</h2>
<p>On Mac, press Cmd + Space, type Terminal, and press Enter.</p>
<p>On Windows, install Windows Terminal from the Microsoft Store. Open it and use PowerShell first. After you install Git, you will also see Git Bash.</p>
<h2>Step 4: Install Node.js</h2>
<p>Node.js gives you <code>npm</code>. Many developer tools are installed with npm.</p>
<p>On Mac, install Homebrew from <a href="https://brew.sh">brew.sh</a>, then run:</p>
<pre><code>brew install node</code></pre>
<p>On Windows, install the LTS version from <a href="https://nodejs.org">nodejs.org</a>. Use the default installer settings, then close and reopen your terminal.</p>
<p>Check that it worked:</p>
<pre><code>node --version</code></pre>
<pre><code>npm --version</code></pre>
<p>If Node is version 18 or higher, you are good.</p>
<h2>Step 5: Install Git</h2>
<p>Git saves your code history. GitHub uses Git.</p>
<p>Check if you already have it:</p>
<pre><code>git --version</code></pre>
<p>On Mac, install it with Homebrew if it is missing:</p>
<pre><code>brew install git</code></pre>
<p>On Windows, install it from <a href="https://git-scm.com/download/win">git-scm.com/download/win</a> and keep the default settings.</p>
<h2>Step 6: Install Claude Code</h2>
<p>Use the official <a href="https://docs.anthropic.com/en/docs/claude-code/setup">Claude Code setup guide</a>. Install it, then check:</p>
<pre><code>claude --version</code></pre>
<p>Start it:</p>
<pre><code>claude</code></pre>
<p>Log in with Claude Pro or Max in the browser. When you are done, type:</p>
<pre><code>/exit</code></pre>
<p>Later, open any project folder and run <code>claude</code>. That puts your AI engineer inside that project.</p>
<h2>Step 7: Connect GitHub</h2>
<p>Install the GitHub CLI from <a href="https://cli.github.com">cli.github.com</a>.</p>
<p>On Mac:</p>
<pre><code>brew install gh</code></pre>
<p>On Windows:</p>
<pre><code>winget install --id GitHub.cli</code></pre>
<p>Log in:</p>
<pre><code>gh auth login</code></pre>
<p>Choose GitHub.com, HTTPS, and browser login. Verify it:</p>
<pre><code>gh auth status</code></pre>
<p>This lets your AI helper create repos, commit work, and push code safely through your GitHub account.</p>
<h2>Step 8: Add Codex for audits</h2>
<p><em>You can skip this on day one.</em> When your first project works, install Codex from the official <a href="https://developers.openai.com/codex">OpenAI Codex docs</a>.</p>
<p>A simple workflow is: Claude Code builds. Codex audits. Claude Code fixes. Ask Codex: <em>audit this repo for bugs, broken flows, mobile issues, and security risks.</em></p>
<h2>Step 9: Connect hosting</h2>
<p>Use Vercel for simple websites and frontends:</p>
<pre><code>npm install -g vercel</code></pre>
<pre><code>vercel login</code></pre>
<p>Use Railway for APIs, bots, workers, and databases:</p>
<pre><code>npm install -g @railway/cli</code></pre>
<pre><code>railway login</code></pre>
<p>Use Render when you want frontend and backend in one hosted service. Render is mostly set up from the dashboard after connecting GitHub.</p>
<h2>Your first real workflow</h2>
<p>Every new project can start like this:</p>
<pre><code>mkdir -p ~/projects/my-new-build</code></pre>
<pre><code>cd ~/projects/my-new-build</code></pre>
<pre><code>claude</code></pre>
<p>Then say what you want in normal English: <em>Build the first version, initialize git, create a private GitHub repo with gh, push it, and tell me the repo URL.</em></p>
<h2>Safety rules</h2>
<ul>
  <li>Never paste private keys, seed phrases, API keys, or bearer tokens into AI chat.</li>
  <li>Put secrets in Vercel, Railway, or Render environment variables.</li>
  <li>Make sure <code>.env</code> is in <code>.gitignore</code>.</li>
  <li>Use GitHub login in your real browser.</li>
  <li>Save important local secrets in a password manager.</li>
</ul>
<h2>You are ready when</h2>
<p>These commands all work in one terminal:</p>
<pre><code>node --version</code></pre>
<pre><code>npm --version</code></pre>
<pre><code>git --version</code></pre>
<pre><code>claude --version</code></pre>
<pre><code>gh auth status</code></pre>
<p>That is the beginner unlock: one laptop, one terminal, AI help, GitHub, and deployment ready to go.</p>
<p><em>By SHY.</em></p>
`.trim()
const DEVELOPER_TERMINAL_SETUP_IMAGE = '/brand/developer-terminal-setup.jpg'
const OFFICIAL_CONTENT: Record<string, ContentEntry> = {
  'developer-terminal-setup': {
    type: 'text',
    content: DEVELOPER_TERMINAL_SETUP_ARTICLE,
    creator: SAFE_OFFICIAL_CREATOR,
    capRaw: Number(process.env.CREATOR_DEVELOPER_GUIDE_PRICE_RAW ?? '100000'),
    rateRaw: 1000,
    mode: 'unlock',
    title: 'Before You Build: AI Terminal Setup',
    description: 'A simple beginner guide to setting up one terminal for AI coding, GitHub, and deployment.',
    authorName: 'SHY',
    xHandle: 'Hash_PayLink',
    coverImage: DEVELOPER_TERMINAL_SETUP_IMAGE,
    category: 'developers',
    reviewStatus: 'approved',
    reviewedAt: Date.now(),
    reviewNote: 'Developer setup',
    ts: Date.now(),
  },
  'worldcup-news': {
    type: 'url',
    content: OFFICIAL_WORLD_CUP_NEWS_URL,
    creator: SAFE_OFFICIAL_CREATOR,
    capRaw: Number(process.env.CREATOR_WORLD_CUP_NEWS_PRICE_RAW ?? '100000'),
    rateRaw: 1000,
    mode: 'unlock',
    title: 'World Cup News Pulse',
    description: 'Paid tournament context and market-moving headlines for readers who want the full source.',
    authorName: 'HashpayStream Pulse',
    xHandle: 'Hash_PayLink',
    coverImage: '/brand/world-globe.png',
    category: 'worldcup-news',
    reviewStatus: 'approved',
    reviewedAt: Date.now(),
    reviewNote: '',
    ts: Date.now(),
  },
  'worldcup-scores': {
    type: 'scores',
    content: 'worldcup-scores',
    creator: SAFE_OFFICIAL_CREATOR,
    capRaw: Number(process.env.CREATOR_WORLD_CUP_SCORES_PRICE_RAW ?? '100000'),
    rateRaw: 1000,
    mode: 'unlock',
    title: 'World Cup Scores',
    description: 'Live World Cup scores with exact Polymarket market routes when a fixture is confidently matched.',
    authorName: 'HashpayStream desk',
    xHandle: 'Hash_PayLink',
    coverImage: '/brand/world-globe.png',
    category: 'live-scores',
    reviewStatus: 'approved',
    reviewedAt: Date.now(),
    reviewNote: '',
    ts: Date.now(),
  },
  'hashwatch-video-demo': {
    type: 'video',
    content: '/hashwatch-pay-as-you-watch-demo.mp4',
    durationSeconds: 30,
    creator: SAFE_OFFICIAL_CREATOR,
    capRaw: 0,
    rateRaw: 1000,
    mode: 'unlock',
    title: 'HashWatch: Pay-As-You-Watch Demo',
    description: 'A 30 second in-platform walkthrough for testing HashWatch checkpoints, receipts, and refundable unwatched balance.',
    authorName: 'HashpayStream Studio',
    xHandle: 'Hash_PayLink',
    coverImage: 'https://images.unsplash.com/photo-1492724441997-5dc865305da7?auto=format&fit=crop&w=1200&q=80',
    category: 'hashwatch',
    reviewStatus: 'approved',
    reviewedAt: Date.now(),
    reviewNote: 'HashWatch',
    ts: Date.now(),
  },
  ...Object.fromEntries(OFFICIAL_EBOOKS.map((book, index) => [book.id, {
    type: 'book' as const,
    content: book.gutenbergId ? `gutenberg:${book.gutenbergId}` : `preview:${book.id}`,
    creator: SAFE_OFFICIAL_CREATOR,
    capRaw: Number(process.env.CREATOR_EBOOK_PRICE_RAW ?? '100000'),
    rateRaw: 1000,
    mode: 'unlock' as const,
    title: book.title,
    description: book.description,
    authorName: book.source,
    xHandle: 'Hash_PayLink',
    coverImage: book.coverUrl || openLibraryCover(book.identifier, book.title, book.tag),
    category: 'ebooks',
    reviewStatus: 'approved' as const,
    reviewedAt: Date.now(),
    reviewNote: book.tag,
    ts: Date.now(),
  }])),
}
async function readOfficialWorldCupNewsEntry(contentId: string): Promise<ContentEntry | null> {
  if (!contentId.startsWith('worldcup-news-')) return null
  const feed = await getPolyWorldcupNewsFeed().catch(() => null)
  const articles = feed?.articles ?? []
  const match = articles.find((article, index) => polyWorldcupArticleId(article, index) === contentId)
  if (!match?.url) return null
  return {
    type: 'url',
    content: match.url,
    creator: SAFE_OFFICIAL_CREATOR,
    capRaw: Number(process.env.CREATOR_WORLD_CUP_NEWS_PRICE_RAW ?? '100000'),
    rateRaw: 1000,
    mode: 'unlock',
    title: match.title,
    description: match.description,
    authorName: match.source || 'HashpayStream Pulse',
    xHandle: 'Hash_PayLink',
    coverImage: match.image || '/brand/world-globe.png',
    category: 'worldcup-news',
    reviewStatus: 'approved',
    reviewedAt: Date.now(),
    reviewNote: '',
    ts: Date.now(),
  }
}
const pool = hasRenderDurableStore()?{query:queryDurablePostgres}:null

function cleanReviewStatus(value: unknown): ContentEntry['reviewStatus'] {
  const status = String(value ?? 'pending').trim().toLowerCase()
  return status === 'approved' || status === 'rejected' ? status : 'pending'
}
function rowToContentEntry(row: Record<string, unknown>): ContentEntry {
  const type = String(row.type ?? '')
  return {
    type: type === 'url' ? 'url' : type === 'scores' ? 'scores' : type === 'book' ? 'book' : type === 'video' ? 'video' : 'text',
    content: String(row.content ?? ''),
    creator: String(row.creator ?? ''),
    capRaw: Number(row.cap_raw ?? 0),
    rateRaw: Number(row.rate_raw ?? 0),
    mode: String(row.mode) === 'stream' ? 'stream' : 'unlock',
    title: String(row.title ?? ''),
    description: String(row.description ?? ''),
    authorName: String(row.author_name ?? ''),
    xHandle: String(row.x_handle ?? ''),
    coverImage: String(row.cover_image ?? ''),
    category: String(row.category ?? 'crypto'),
    reviewStatus: cleanReviewStatus(row.review_status),
    reviewedAt: row.reviewed_at instanceof Date ? row.reviewed_at.getTime() : null,
    reviewNote: String(row.review_note ?? ''),
    ts: row.updated_at instanceof Date ? row.updated_at.getTime() : Date.now(),
  }
}
async function readContentEntry(contentId: string): Promise<ContentEntry | null> {
  if (OFFICIAL_CONTENT[contentId]) return OFFICIAL_CONTENT[contentId]
  if (contentId.startsWith('worldcup-score-')) {
    return {
      ...OFFICIAL_CONTENT['worldcup-scores'],
      title: 'World Cup Scores',
      content: contentId,
      ts: Date.now(),
    }
  }
  const officialNews = await readOfficialWorldCupNewsEntry(contentId)
  if (officialNews) return officialNews
  if (pool) {
    const result = await pool.query('select * from streampay_creator_content where content_id = $1 limit 1', [contentId])
    if (!result.rowCount) return null
    return rowToContentEntry(result.rows[0])
  }
  return null
}
function parseCheckpointReceiptId(receiptId: string) {
  const value = String(receiptId || '').trim().toLowerCase()
  if (!value.startsWith('hps-checkpoint-')) return ''
  const vault = value.slice('hps-checkpoint-'.length)
  return isAddress(vault) ? vault : ''
}
function rowToCheckpointUnlockEntry(row: Record<string, unknown>): CheckpointUnlockEntry {
  return {
    contentId: String(row.content_id ?? ''),
    walletAddress: String(row.wallet_address ?? ''),
    vaultAddress: String(row.vault_address ?? ''),
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Date.now(),
  }
}
export async function findCreatorUnlockReceipt(activityId: string) {
  const id = String(activityId ?? '').trim()
  if (!id) return null
  if (pool) {
    const result = await pool.query(
      `select
         u.content_id,
         u.agent_slug,
         u.wallet_address,
         u.payment_transaction,
         u.receipt_activity_id,
         u.og_root_hash,
         u.og_tx_hash,
         u.og_explorer,
         u.og_archived_at,
         u.unlocked_at,
         c.creator,
         c.type,
         c.cap_raw,
         c.mode,
         c.title,
         c.description,
         c.category
       from streampay_creator_unlocks u
       left join streampay_creator_content c on c.content_id = u.content_id
       where u.receipt_activity_id = $1
       order by u.updated_at desc
       limit 1`,
      [id],
    )
    if ((result.rowCount ?? 0) > 0) return creatorUnlockReceiptFromRow(result.rows[0], id)
    return null
  }
  return null
}
function creatorUnlockReceiptFromRow(row: Record<string, unknown>, activityId: string) {
  const capRaw = Math.max(1, Number(row.cap_raw ?? 0) || 0)
  const amount = Math.ceil(capRaw) / 1_000_000
  const txRef = String(row.payment_transaction ?? '')
  const payer = String(row.wallet_address ?? '')
  const creator = String(row.creator ?? '')
  const contentId = String(row.content_id ?? '')
  const category = String(row.category ?? 'creator')
  const contentType = String(row.type ?? 'text')
  const title = String(row.title ?? '').trim() || (
    contentType === 'video' || category === 'hashwatch'
      ? 'HashWatch video unlocked'
      : contentType === 'book' || category === 'ebooks'
      ? 'Book unlocked'
      : 'Creator content unlocked'
  )
  const proofHash = createHash('sha256').update([
    'hashpaystream-x402-receipt',
    activityId,
    contentId,
    payer,
    creator,
    txRef,
    String(amount),
  ].join(':')).digest('hex')
  return {
    type: 'circle_gateway_x402_receipt',
    activityId,
    agentSlug: String(row.agent_slug ?? ''),
    title,
    amount: `${amount.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 })} USDC`,
    asset: 'USDC',
    chain: 'arc',
    txHash: txRef || proofHash,
    payer,
    merchantId: creator,
    source: 'x402',
    detail: `${category === 'hashwatch' || contentType === 'video' ? 'HashWatch pay-as-you-watch access' : category === 'developers' ? 'Developer guide access' : category === 'ebooks' || contentType === 'book' ? 'Ebook reader access' : 'Creator content access'} on HashpayStream`,
    createdAt: row.unlocked_at instanceof Date ? row.unlocked_at.getTime() : Date.now(),
    proof: {
      kind: 'circle_gateway_x402',
      provider: 'Circle Gateway',
      service: 'HashpayStream Creator Checkout',
      payer,
      seller: creator,
      amount: `${amount.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 })} USDC`,
      network: 'Arc',
      transaction: txRef,
      serviceUrl: `${baseUrl()}/api/get-content-x402?id=${encodeURIComponent(contentId)}`,
      generatedAt: new Date().toISOString(),
      receiptHash: proofHash,
      proofHash,
      contentId,
      contentType,
      category,
    },
    og: String(row.og_tx_hash ?? '') || String(row.og_root_hash ?? '') || String(row.og_explorer ?? '')
      ? {
          rootHash: String(row.og_root_hash ?? ''),
          ogTxHash: String(row.og_tx_hash ?? ''),
          ogExplorer: String(row.og_explorer ?? ''),
          archivedAt: row.og_archived_at instanceof Date ? row.og_archived_at.getTime() : Date.now(),
        }
      : undefined,
  }
}
export async function updateCreatorUnlockOgProof(activityId: string, og?: {
  rootHash?: string
  ogTxHash?: string
  ogExplorer?: string
  archivedAt?: number
}) {
  const id = String(activityId ?? '').trim()
  if (!id || !og || (!og.rootHash && !og.ogTxHash && !og.ogExplorer)) return false
  if (pool) {
    const result = await pool.query(
      `update streampay_creator_unlocks
       set og_root_hash = $2,
           og_tx_hash = $3,
           og_explorer = $4,
           og_archived_at = to_timestamp($5 / 1000.0),
           updated_at = now()
       where receipt_activity_id = $1`,
      [
        id,
        String(og.rootHash ?? ''),
        String(og.ogTxHash ?? ''),
        String(og.ogExplorer ?? ''),
        Number(og.archivedAt || Date.now()),
      ],
    )
    return (result.rowCount ?? 0) > 0
  }
  let updated = false
  return false
}
export async function findCheckpointReceipt(receiptId: string) {
  const vault = parseCheckpointReceiptId(receiptId)
  if (!vault) return null

  let unlock: CheckpointUnlockEntry | null = null
  if (pool) {
    const result = await pool.query(
      `select *
       from streampay_checkpoint_unlocks
       where lower(vault_address) = $1
       order by updated_at desc
       limit 1`,
      [vault],
    )
    unlock = (result.rowCount ?? 0) > 0 ? rowToCheckpointUnlockEntry(result.rows[0]) : null
  } else {
    return null
  }
  if (!unlock) return null

  const entry = await readContentEntry(unlock.contentId)
  if (!entry) return null
  const state = await verifyCheckpointVaultState(unlock.contentId, entry, unlock.vaultAddress, { allowRefunded: true })
  const released = Number(BigInt(state.releasedAmount)) / 1_000_000
  const total = Number(BigInt(state.totalAmount)) / 1_000_000
  const refundable = Number(BigInt(state.refundableAmount)) / 1_000_000
  const progress = total > 0 ? Math.min(100, Math.round((released / total) * 100)) : 0
  const proofHash = createHash('sha256').update(JSON.stringify({
    type: 'hashpaystream_checkpoint_receipt',
    receiptId,
    contentId: unlock.contentId,
    vaultAddress: unlock.vaultAddress,
    reader: state.sender,
    creator: entry.creator,
    releasedAmount: state.releasedAmount,
    refundableAmount: state.refundableAmount,
    totalAmount: state.totalAmount,
  })).digest('hex')

  return {
    type: 'hashpaystream_checkpoint_receipt',
    activityId: receiptId,
    agentSlug: 'hashpaystream',
    title: entry.type === 'video' ? 'Pay-as-you-watch checkpoint receipt' : 'Pay-as-you-read checkpoint receipt',
    amount: `${released.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 })} USDC`,
    asset: 'USDC',
    chain: 'arc',
    txHash: unlock.vaultAddress,
    payer: state.sender,
    merchantId: entry.creator,
    source: 'streampay',
    settlementType: 'checkpoint-escrow',
    detail: `${entry.title || 'Creator content'} - ${progress}% released, ${refundable.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 })} USDC refundable`,
    createdAt: unlock.createdAt,
    proof: {
      service: 'HashpayStream checkpoint escrow',
      network: 'Arc Mainnet',
      transaction: unlock.vaultAddress,
      payer: state.sender,
      seller: entry.creator,
      amount: state.releasedAmount,
      totalAmount: state.totalAmount,
      refundableAmount: state.refundableAmount,
      releasedAmount: state.releasedAmount,
      contentId: unlock.contentId,
      checkpointProgress: progress,
      receiptHash: proofHash,
      proofHash,
    },
  }
}
function toContentBytes32(value: string): `0x${string}` {
  if (/^0x[0-9a-fA-F]{64}$/.test(value)) return value as `0x${string}`
  const bytes = Array.from(new TextEncoder().encode(value))
  const hex = bytes.map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 64).padEnd(64, '0')
  return `0x${hex}` as `0x${string}`
}
function baseUrl() {
  return (process.env.HASH_PAYLINK_BASE_URL ?? process.env.PUBLIC_APP_URL ?? 'https://hashpaylink.com').replace(/\/+$/, '')
}
class CheckpointVerificationUnavailable extends Error {
  constructor() { super('Could not verify the previous session. Please try again shortly.') }
}
async function verifyCheckpointVaultState(contentId: string, entry: ContentEntry, vault: string, options: { allowRefunded?: boolean } = {}, client: Pick<typeof arcClient, 'getBytecode' | 'readContract'> = arcClient) {
  const code = await client.getBytecode({ address: vault as `0x${string}` }).catch(() => { throw new CheckpointVerificationUnavailable() })
  if (!code || code === '0x') {
    throw new Error('Checkpoint escrow is not active on Arc yet. Start pay-as-you-read again.')
  }

  const info = await client.readContract({
    address: vault as `0x${string}`,
    abi: CHECKPOINT_VAULT_ABI,
    functionName: 'vaultInfo',
  }).catch(() => { throw new CheckpointVerificationUnavailable() }) as readonly [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`, bigint, bigint, bigint, boolean, boolean]

  const sender = info[0]
  const recipient = info[1]
  const relayer = info[3]
  const vaultContentId = info[4]
  const totalAmount = info[5]
  const releasedAmount = info[6]
  const refundableAmount = info[7]
  const refunded = info[8]
  const funded = info[9]
  const rawKey = process.env.RELAYER_PRIVATE_KEY_ARC_MAINNET
  if (!rawKey) throw new Error('Checkpoint relayer is not configured.')
  if (recipient.toLowerCase() !== entry.creator.toLowerCase()) {
    throw new Error('This checkpoint escrow does not pay the content creator.')
  }
  if (vaultContentId.toLowerCase() !== toContentBytes32(contentId).toLowerCase()) {
    throw new Error('This checkpoint escrow is for a different content item.')
  }
  if (totalAmount < BigInt(Math.max(1, entry.capRaw))) {
    throw new Error('Checkpoint escrow budget is below this content cap.')
  }
  if (!funded) throw new Error('Checkpoint escrow is not funded yet.')
  if (refunded && !options.allowRefunded) throw new Error('This checkpoint escrow has been refunded.')
  if (!isAddress(relayer)) throw new Error('Checkpoint escrow relayer is invalid.')

  return {
    sender,
    totalAmount: totalAmount.toString(),
    releasedAmount: releasedAmount.toString(),
    refundableAmount: refundableAmount.toString(),
    refunded,
  }
}
