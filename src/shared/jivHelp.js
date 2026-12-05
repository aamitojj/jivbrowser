'use strict';

// Offline product help. Steps describe installed controls and never execute an action.
const GUIDES = [
  ['Start here', 'first-steps', 'Get started with Jiv', /get started (?:with|using) jiv|what can jiv do|how (?:do i|to) use jiv(?: browser)?[?!.]?$|^help$|^jiv help$/, [
    'Open Chat and ask a question about a Jiv feature, such as “How do I export a page?”',
    'For general questions, connect a provider from the AI picker → AI settings, test it, and turn on AI-assisted mode.',
    'Use Tools beside the message box for page, file, profile and Trade shortcuts. Use Guides for step-by-step help.',
  ]],
  ['Start here', 'ai-setup', 'Connect Groq or another AI provider', /(?:connect|set up|configure|add|switch|change|test|enable).{0,40}(?:groq|ai provider|ai model|api key|ollama)|(?:groq|ai provider|ai model|api key|ollama).{0,35}(?:setup|settings|connect|change)|^groq$|^connect ai$/, [
    'Open Chat’s AI picker → AI settings. Expand Add or edit a provider and choose Groq or your preferred provider.',
    'Paste the API key into Jiv’s provider form. Choose Save & test and wait for a successful response.',
    'Under Use AI in, choose a provider for Browser AI and Jiv Trade AI. Use the toolbar’s Normal / AI switch to enable AI-assisted mode.',
  ]],
  ['Start here', 'ai-repair', 'Fix a bot that does not answer', /(?:jiv|bot|chat|ai).{0,28}(?:not answer|not responding|not working|is off|no reply)|(?:groq|ai).{0,22}(?:error|limit|slow|failed)|^why is ai off/, [
    'Open the toolbar’s Normal / AI control and enable AI-assisted mode for general questions.',
    'Open the AI picker → AI settings. Test the provider and confirm it is selected for Browser AI. If it rejects the key, replace it in the provider form and test again.',
    'If the provider is unavailable or rate limited, test a second provider and add it to the backup order. Jiv’s built-in Guides work locally while you troubleshoot.',
  ]],
  ['Browse', 'tabs', 'Find tabs and reopen closed pages', /(?:search|find|reopen|restore|group).{0,28}(?:tabs?|closed page)|^search tabs$|^more tools$|(?:view (?:page )?source|developer tools|hard reload)/, [
    'Open ⋮ → More tools → Search tabs, or press Ctrl+Shift+A. Type part of the title or address and select a result.',
    'Press Ctrl+Shift+T to reopen the last closed tab. Right-click a tab for actions such as Pin or Duplicate.',
    'More tools also contains View page source, Developer tools, and Hard reload.',
  ]],
  ['Browse', 'bookmarks', 'Save, import and organise bookmarks', /(?:bookmark manager|bookmarks?|favourites).{0,30}(?:add|import|export|organis|save|show|find)|(?:add|import|export|save|manage|organis|show).{0,35}(?:bookmark|favourite)|^bookmarks?$/, [
    'To bookmark the current tab, click the star or press Ctrl+D.',
    'Open ⋮ → Bookmarks and lists → Bookmark manager to organise links and folders.',
    'Use Import bookmarks and settings for browser imports or use Import / Export from Bookmark manager.',
  ]],
  ['Browse', 'downloads', 'Find and manage downloads', /(?:show|find|manage|pause|resume|open|where|change).{0,34}(?:download|download folder)|(?:download folder|download manager)|^downloads$/, [
    'Press Ctrl+J or open ⋮ → Downloads.',
    'Use the controls on the file to open its location, pause or resume an active download, or retry a failed one.',
    'For download location or transfer settings, open Settings → Downloads.',
  ]],
  ['Browse', 'privacy', 'Use Incognito and manage browser data', /(?:incognito|private window|clear browsing|delete browsing data|clear cookies|password manager|import passwords)/, [
    'Open ⋮ → New Incognito window or press Ctrl+Shift+N for a private session.',
    'Use ⋮ → Delete browsing data to review the categories and time range before clearing them.',
    'Use ⋮ → Passwords and autofill for password management or supported password imports. Review imported entries before saving.',
  ]],
  ['Browse', 'reading', 'Find, read or translate a page', /(?:reader mode|find (?:text )?(?:on|in|this) (?:the )?page|how (?:do i|to) translate (?:a|the|this) page)/, [
    'Press Ctrl+F to find text on the open page. Use ⋮ → Reader mode to open the simplified reading view when available.',
    'For translation, open Chat → Tools → Translate page with an AI provider connected and AI-assisted mode enabled.',
    'For a copy of the readable text and tables, use Scan and export page.',
  ]],
  ['Pages and files', 'export', 'Scan a page and save Word, Excel or PDF', /(?:export|scan|capture|save|convert).{0,35}(?:page|website|webpage).{0,30}(?:word|excel|pdf|file|table)|(?:page|website|webpage).{0,28}(?:export|to word|to excel|to pdf)|(?:scan and export|export (?:a |the |this )?page)|(?:extract|copy).{0,24}(?:table|page text)/, [
    'Open the page and use the Scan and export page toolbar button, or find it in Chat → Tools.',
    'Choose Word, Excel or PDF and select a save location. Excel places detected tables on separate sheets.',
    'Choose Attach to AI chat to ask about what was captured. The scan uses loaded text and tables from the main page and excludes editable form values.',
  ]],
  ['Pages and files', 'attachments', 'Attach files and ask questions', /(?:attach|upload|analys[ez]|summaris[ez]|read).{0,32}(?:files?|document|pdf|screenshot)|(?:attachments?|pdf).{0,30}(?:chat|jiv|upload)|^attachments$/, [
    'Click the paperclip in Chat, or drop the document onto the panel. Wait for the attachment chip to finish processing.',
    'Ask a specific question, such as “What dates appear in this document?” or choose Summarise files in Chat → Tools.',
    'Jiv asks before sharing an attachment with a cloud AI. You can remove files with the × on their chips.',
  ]],
  ['Forms and visas', 'profile', 'Set up your profile and fill a form', /(?:jiv profile|(?:create|edit|set up|manage|complete|import).{0,25}(?:my |jiv )?profile|(?:how (?:do i|to)|can jiv).{0,35}fill.{0,24}(?:form|application))/, [
    'Open the profile button or Chat → Tools → Manage profile. Enter your details or use Import details file and review the extracted values.',
    'Open the form you want to fill and enable AI-assisted mode. Click Fill form to review the proposed values.',
    'Apply the values you approve, check the result against your documents, then submit the form yourself.',
  ]],
  ['Forms and visas', 'visa', 'Find visa tools and document checklists', /(?:visa tools|visa checklist|documents checklist|jiv.{0,22}(?:visa|ds-160|slot finder)|how.{0,30}(?:use|open).{0,20}(?:checklist|slot finder)|visa update settings)/, [
    'Open ⋮ → Jiv AI → US & Canada visas for the visa workspace, or use Documents checklist for a preparation list.',
    'Use the Slot finder from the Jiv AI menu when working with a supported scheduling page.',
    'Check fees, documents, eligibility and appointment availability against the relevant official government portal before applying.',
  ]],
  ['Forms and visas', 'itr', 'Open Jiv ITR and review proposed fields', /(?:jiv itr|income tax.{0,18}(?:jiv|tool)|(?:how.{0,20}(?:use|open)|guide.{0,12}) itr|^itr help$)/, [
    'Open Chat → Tools → ITR, or enter jiv://itr in the address bar.',
    'Review the supported assessment year and the figures shown. Sign in to the official e-Filing portal yourself before using page fill.',
    'Check all proposed values and the applicable rules before filing.',
  ]],
  ['Trade', 'kite', 'Connect Zerodha Kite and check the session', /(?:connect|set up|login|sign in|link).{0,30}(?:zerodha|kite)|(?:zerodha|kite).{0,32}(?:connect|login|session|sign in)|^kite setup$/, [
    'Open Trade and choose Connect Zerodha. Follow the prompts for your Kite Connect settings and sign-in.',
    'Check the connection indicator before using live prices. Reconnect from the same control if the session expires.',
    'Use Paper mode to test the workspace without sending live orders.',
  ]],
  ['Trade', 'watchlists', 'Create watchlists and add symbols', /\bwatch\s*lists?\b|(?:add|remove|search).{0,20}symbols?.{0,15}(?:trade|list)/, [
    'Open Trade and locate Watchlist in the left sidebar. Use + to create another list and double-click its numbered tab to rename it.',
    'Connect Zerodha Kite, then search above the list and select a symbol to add it.',
    'Choose a symbol in the watchlist to view its chart. Jiv supports up to nine watchlists with 100 symbols per list.',
  ]],
  ['Trade', 'paper', 'Find Paper and Live trading controls', /(?:paper trading|paper mode|live mode|paper.{0,12}live|simulat(?:e|ed).{0,10}orders)/, [
    'Open Trade and check the Paper or Live badge before preparing an order.',
    'Paper simulates order execution. Use it to practise finding symbols and reviewing an order ticket.',
    'Live mode requires a connected account and explicit confirmation in Trade settings. Review quantities, order types and limits before submitting.',
  ]],
  ['Trade', 'review', 'Read Market brief and review order execution', /(?:market brief|execution review|end.of.day (?:review|execution)|jiv.{0,18}slippage)/, [
    'Select a symbol from the watchlist, open its chart and choose Market brief to see available quote timestamps and chart indicators.',
    'Open Orders → End-of-day execution review to compare fills with the order reference and see slippage and estimated charges where available.',
    'Use the displayed figures to check what happened. Trade AI commentary is available when a provider is configured.',
  ]],
  ['Browse', 'jiv-search', 'Search the web with Jiv Search', /(?:jiv search|search (?:the web|online) with jiv)/, [
    'Open Chat → Tools → Jiv Search, or type search: followed by your question in Chat.',
    'Open the sources to verify the summary. Use the browser’s address bar for an ordinary web search.',
    'Search providers and API keys for Jiv Search are managed separately in browser Settings → Jiv Search.',
  ]],
  ['Browse', 'appearance', 'Change themes, zoom and gestures', /(?:how|where|can i).{0,24}(?:theme|dark mode|zoom|gesture)|(?:jiv|browser).{0,22}(?:theme|dark mode|zoom|gesture)/, [
    'Open ⋮ → Settings → Appearance to change the browser theme.',
    'Use Ctrl++ or Ctrl+Minus to zoom and Ctrl+0 to reset. The ⋮ menu also has zoom and full-screen controls.',
    'Use ⋮ → Help → Mouse gestures or Keyboard shortcuts to review the available controls.',
  ]],
  ['Trade', 'trade-ai', 'Configure AI for Jiv Trade', /(?:jiv trade|trade ai|trading ai).{0,26}(?:provider|model|settings|assistant)|(?:provider|model).{0,24}(?:trade ai|jiv trade)/, [
    'Open Chat’s AI picker → AI settings and test the provider you want to use.',
    'Under Use AI in, select the provider for Jiv Trade AI. Enable AI-assisted mode before requesting AI commentary.',
    'Open a chart’s Market brief or Orders → End-of-day execution review. The app computes the figures and AI can explain the available results.',
  ]],
  ['Maintenance', 'update', 'Check for JivBrowser updates', /(?:update|upgrade|new version).{0,28}(?:jiv|browser)|(?:jiv|browser).{0,22}(?:update|upgrade)|^check for updates$|^updates$/, [
    'Use the toolbar Updates control or Chat → Tools → Check for updates.',
    'Open the Updates panel to read the version and release notes. Follow the in-app download and verification prompts if an update is offered.',
    'If a change is still in development, it will appear in Updates only after it is released.',
  ]],
].map(([group, id, title, match, steps]) => ({ group, id, title, match, steps }));

function guideDirectory() {
  return GUIDES.map(({ group, id, title, steps }) => ({ group, id, title, steps }));
}


// Only rewrite known product vocabulary. User messages sent to models or actions stay untouched.
const WORDS = { wathclist: 'watchlist', watclist: 'watchlist', dowloads: 'downloads', atachment: 'attachment', privte: 'private' };
function normaliseQuery(query) {
  return String(query || '').slice(0, 500).normalize('NFKC').toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\bwon't\b/g, 'will not').replace(/\bcan't\b/g, 'cannot')
    .replace(/\b(\w+)n't\b/g, '$1 not')
    .replace(/\b(?:watch[-\s]+list|web[-\s]+page|spread[-\s]+sheet)\b/g, (word) => word.replace(/[-\s]/g, ''))
    .replace(/\b\w+\b/g, (word) => Object.hasOwn(WORDS, word) ? WORDS[word] : word)
    .replace(/[?!]+(?=\s|$)/g, '.')
    .replace(/\s+/g, ' ').trim().replace(/[.,:; ]+$/, '');
}

const FEATURE_PHRASES = [
  ['trade-ai', /\b(?:jiv trade|trade ai|trading ai)\b.{0,45}\b(?:groq|ollama|provider|ai model|ai settings)\b|\b(?:groq|ollama|provider|ai model)\b.{0,36}\b(?:for trade|in trade|jiv trade|trade ai)\b/],
  ['ai-repair', /\b(?:jiv|chat|bot|groq|ai)\b.{0,35}\b(?:not (?:answer|reply|respond|work)|no answers?|stopped (?:answering|replying)|nothing back|keeps timing out)|\b(?:cannot get|getting no)\b.{0,28}\b(?:reply|answer|response)\b.{0,18}\b(?:jiv|chat|bot|ai)\b/],
  ['ai-setup', /\b(?:where|how)\b.{0,45}\b(?:past[ei]|us[ei]|put|enter)\b.{0,22}\b(?:groq|api key|provider key)\b/],
  ['export', /\b(?:page|webpage|website|current tab)\b.{0,40}\b(?:spreadsheet|word doc|docx|xlsx|download as pdf)\b|\b(?:save|export|turn|convert|copy|extract)\b.{0,28}\b(?:page|webpage|website|current tab|tables?)\b.{0,36}\b(?:spreadsheet|word|excel|docx|xlsx|pdf)\b/],
  ['tabs', /\b(?:closed|lost) (?:a |my |the )?tab\b.{0,38}\b(?:get it back|bring it back|recover|restore)\b|\b(?:get|bring|recover)\b.{0,22}\bclosed tab\b/],
  ['downloads', /\b(?:where did|where is|where are|where can i find)\b.{0,32}\b(?:downloaded file|file (?:i |we )?downloaded|downloads?)\b/],
  ['watchlists', /\b(?:add|put|keep|track|save)\b.{0,25}\b(?:stocks?|symbols?)\b.{0,25}\b(?:watchlist|list in (?:jiv )?trade)\b/],
  ['bookmarks', /\b(?:save|keep)\b.{0,25}\b(?:page|site|link)\b.{0,25}\b(?:for later|as a favourite|as a favorite)\b/],
];

const GENERAL = /\b(?:(?:write|draft|compose) (?:me )?(?:an? )?(?:short |long )?(?:story|poem|essay|email)|translate (?:this|the following) sentence|what (?:stocks?|shares?) (?:should|can) i buy|which stocks?|should i buy|recommend (?:a )?stocks?)\b|^(?:buy|sell|cancel|place|execute|exit|confirm)\b/;

function matchTopic(value) {
  const product = /\b(?:jiv(?:browser|trade)?|groq|zerodha|kite|incognito|ollama|devtools|watchlists?)\b/.test(value);
  const direct = /^(?:help|search tabs|more tools|reader mode|connect ai|bookmarks?|downloads|attachments|updates|check for updates|itr help|market brief|execution review)$/.test(value);
  const request = /^(?:(?:hi|hey) (?:jiv[,.]? )?)?(?:please\b|how\b|where\b|why\b|can (?:i|you|jiv)\b|could (?:i|you)\b|is there\b|show me\b|guide\b|help\b|i (?:want to|need to|would like|am trying)|i'm trying\b)/.test(value);
  const problem = /\b(?:not answer|not reply|not work|not respond|no reply|is off|stopped answering)/.test(value);
  if (!product && !direct && !request && !problem && !/\bclosed (?:a |my |the )?tab\b.*\bback\b/.test(value)) return null;
  const phrase = FEATURE_PHRASES.find(([, match]) => match.test(value));
  const g = phrase ? GUIDES.find(({ id }) => id === phrase[0]) : GUIDES.find(({ match }) => match.test(value));
  return g ? { id: g.id, title: g.title, steps: g.steps } : null;
}

function findGuide(query, previousId = '', previousStep = 0) {
  const value = normaliseQuery(query);
  if (!value || GENERAL.test(value) || /\b(?:do not|not interested in)\b.*\b(?:instead|rather|just)\b/.test(value)) return null;

  // Multiple complete questions can have different targets. Ask before choosing one.
  const clauses = value.split(/\.\s+|;\s*|\s+and\s+(?=(?:how|where|can i|could i)\b)/);
  if (clauses.length > 1 && clauses.length <= 4) {
    const topics = clauses.map(matchTopic);
    if (topics.some(Boolean) && topics.some((topic, i) => !topic && /^(?:and )?(?:how|why|where|what|can|could)\b/.test(clauses[i]))) return null;
    if (topics.every(Boolean) && new Set(topics.map((topic) => topic.id)).size > 1) {
      return { choices: [...new Map(topics.map((topic) => [topic.id, topic])).values()] };
    }
  }

  const topic = matchTopic(value);
  if (topic) return topic;
  const previous = GUIDES.find(({ id }) => id === previousId);
  if (!previous) return null;
  if (previous.id === 'kite' && /^(?:please )?(?:(?:(?:can|could|would) (?:you|jiv) )?(?:(?:add|connect|set up|open) (?:it|this|that|the setup)|set (?:it|this|that) up)(?: for me)?|where (?:do i|can i|should i) (?:enter|paste|add) (?:it|them|the (?:keys?|api key|api secret)))(?: please)?$/.test(value)) {
    return {
      id: previous.id,
      title: previous.title,
      steps: [
        'Choose Open Zerodha setup below.',
        'Enter your Kite API key and API secret in the setup form. Keep both out of chat.',
        'Choose Save keys, then Connect / Login with Kite. Use Test connection to verify the session.',
      ],
    };
  }
  const numbered = /^(?:please )?(?:show|explain|repeat|go to)?\s*(?:me )?step (1|2|3|one|two|three)$/.exec(value);
  const next = /^(?:(?:and )?(?:what(?:'s| is) (?:the next step|next)|what (?:do i|should i) do next)|next step|then what)$/.test(value);
  if (!numbered && !next) return null;
  const names = { one: 1, two: 2, three: 3 };
  const current = Number.isInteger(previousStep) ? Math.max(0, Math.min(previous.steps.length, previousStep)) : 0;
  const number = numbered ? (names[numbered[1]] || Number(numbered[1])) : current + 1;
  if (number > previous.steps.length) return { id: previous.id, title: previous.title, steps: [], step: current, finished: true };
  return { id: previous.id, title: previous.title, steps: [previous.steps[number - 1]], step: number };
}

module.exports = { guideDirectory, findGuide };
