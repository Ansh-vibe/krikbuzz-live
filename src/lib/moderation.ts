// Chat moderation layer 1: obfuscation-resistant lexicon (English + Hinglish).
// Layer 2 (optional LLM classifier) lives in the chat route. If no LLM key is
// configured or the provider fails, the lexicon decision stands — clean chat is
// never blocked just because an AI provider is down.

const ABUSE = [
  'fuck', 'fucker', 'motherfucker', 'shit', 'bitch', 'bastard', 'asshole',
  'dickhead', 'pussy', 'whore', 'slut', 'nigger', 'faggot',
  'chutiya', 'chutiye', 'madarchod', 'bhenchod', 'behenchod', 'gaandu', 'gandu',
  'randi', 'harami', 'bhosdi', 'bhosdike', 'lauda', 'lodu', 'chodu', 'mcbc',
  'kamine', 'kamina', 'saala kutta', 'teri maa', 'teri ma',
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[!1|]/g, 'i')
    .replace(/0/g, 'o')
    .replace(/3/g, 'e')
    .replace(/\$/g, 's')
    .replace(/(.)\1{2,}/g, '$1$1'); // fuuuuck -> fuuck
}

export function lexiconBlocks(text: string): boolean {
  const norm = normalize(text);
  const tokens = norm.split(/[^a-z]+/).filter(Boolean);
  const collapsed = tokens.join('');
  // Spaced-out letters: "f u c k" -> runs of single-char tokens joined.
  const spacedRuns: string[] = [];
  let run = '';
  for (const t of tokens) {
    if (t.length === 1) run += t;
    else { if (run) spacedRuns.push(run); run = ''; }
  }
  if (run) spacedRuns.push(run);
  for (const word of ABUSE) {
    const w = word.replace(/\s+/g, '');
    if (tokens.some((t) => t === w || (w.length >= 4 && t.startsWith(w)))) return true;
    // spaced-out obfuscation: "f u c k" -> collapsed contains the word,
    // but only for longer words to avoid false positives inside normal words.
    if (w.length >= 5 && collapsed.includes(w)) return true;
    if (spacedRuns.some((r) => r.includes(w))) return true;
    if (word.includes(' ') && norm.includes(word)) return true;
  }
  return false;
}
