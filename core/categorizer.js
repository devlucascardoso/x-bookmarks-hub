/**
 * core/categorizer.js
 * Dev-first editable category presets, lightweight auto-classification, and objective auto-tags.
 * Zero dependencies; safe against arbitrary user-defined keywords (no unescaped RegExp).
 */

export const UNCATEGORIZED_ID = 'uncategorized';

export const CATEGORY_COLOR_PALETTE = [
  '#6F8DF2', // Periwinkle
  '#9B82E8', // Lavender
  '#4FBFA8', // Sage / Teal
  '#E3B23C', // Ochre
  '#E77BA6', // Blush
  '#6EB56E', // Moss
  '#F29A4A', // Apricot
  '#8E8E93'  // Warm Stone
];

export const LEGACY_COLOR_MAP = {
  '#60a5fa': '#6F8DF2',
  '#a78bfa': '#9B82E8',
  '#34d399': '#4FBFA8',
  '#fbbf24': '#E3B23C',
  '#f472b6': '#E77BA6',
  '#38bdf8': '#6EB56E',
  '#fb923c': '#F29A4A',
  '#94a3b8': '#8E8E93'
};

export function normalizeCategoryColor(hex) {
  if (typeof hex !== 'string' || !hex.trim()) return CATEGORY_COLOR_PALETTE[0];
  const trimmed = hex.trim();
  const mapped = LEGACY_COLOR_MAP[trimmed.toLowerCase()];
  return mapped || trimmed;
}

export const DEFAULT_CATEGORIES = [
  {
    id: 'ai-agents',
    labels: { en: 'AI & Agents', 'pt-BR': 'IA & Agentes' },
    color: '#9B82E8',
    domains: ['anthropic.com', 'openai.com', 'huggingface.co', 'arxiv.org', 'deepmind.google', 'ollama.com'],
    keywords: [
      'claude', 'anthropic', 'openai', 'chatgpt', 'gpt-4', 'gpt-5', 'gemini', 'llm', 'llms',
      'mcp', 'rag', 'langchain', 'langgraph', 'crewai', 'cursor', 'windsurf', 'copilot', 'codex',
      'deepseek', 'llama', 'mistral', 'ollama', 'huggingface', 'perplexity', 'grok', 'notebooklm',
      'n8n', 'agent', 'agents', 'agentic', 'agente', 'agentes', 'prompt', 'prompts', 'prompting',
      'vibe coding', 'fine-tuning', 'embedding', 'embeddings', 'context window', 'subagent',
      'machine learning', 'deep learning', 'inteligencia artificial', 'ai coding', 'ai agent', 'evals'
    ]
  },
  {
    id: 'dev-engineering',
    labels: { en: 'Dev & Engineering', 'pt-BR': 'Dev & Engenharia' },
    color: '#6F8DF2',
    domains: ['github.com', 'gist.github.com', 'stackoverflow.com', 'developer.mozilla.org', 'docs.rs', 'nodejs.org'],
    keywords: [
      'typescript', 'javascript', 'node.js', 'nodejs', 'python', 'rust', 'golang', 'java', 'c++',
      'sql', 'postgres', 'postgresql', 'mysql', 'sqlite', 'mongodb', 'redis', 'supabase', 'prisma',
      'drizzle', 'docker', 'kubernetes', 'k8s', 'aws', 'cloudflare', 'vercel', 'linux', 'bash',
      'git', 'github actions', 'ci/cd', 'graphql', 'webhook', 'websocket', 'microservices',
      'architecture', 'arquitetura', 'clean code', 'ddd', 'tdd', 'refactor', 'performance', 'cache',
      'queue', 'kafka', 'backend', 'fullstack', 'devops', 'nginx', 'terraform', 'system design',
      'database', 'banco de dados', 'algorithm', 'algoritmo', 'sdk', 'cli', 'manifest v3', 'csp', 'indexeddb'
    ]
  },
  {
    id: 'frontend-design',
    labels: { en: 'Frontend & UI/UX', 'pt-BR': 'Frontend & UI/UX' },
    color: '#E77BA6',
    domains: ['figma.com', 'dribbble.com', 'behance.net', 'codepen.io', 'tailwindcss.com', 'ui.shadcn.com'],
    keywords: [
      'css', 'tailwind', 'shadcn', 'radix', 'framer', 'figma', 'ui/ux', 'ux/ui', 'design system',
      'wireframe', 'prototype', 'prototipo', 'typography', 'tipografia', 'layout', 'landing page',
      'animation', 'animacao', 'three.js', 'webgl', 'canvas', 'svg', 'gsap', 'bento', 'dark mode',
      'responsive', 'responsivo', 'accessibility', 'acessibilidade', 'a11y', 'react', 'next.js',
      'nextjs', 'vue', 'svelte', 'astro', 'vite', 'remix', 'flutter', 'react native', 'swiftui'
    ]
  },
  {
    id: 'tools-repos',
    labels: { en: 'Tools & Resources', 'pt-BR': 'Ferramentas & Recursos' },
    color: '#4FBFA8',
    domains: ['producthunt.com', 'alternativeto.net'],
    keywords: [
      'open source', 'open-source', 'self-hosted', 'self hosted', 'free tool', 'ferramenta',
      'ferramentas', 'boilerplate', 'starter kit', 'template', 'cheatsheet', 'cheat sheet',
      'awesome list', 'chrome extension', 'browser extension', 'extensao', 'plugin', 'biblioteca',
      'library', 'repositorio', 'utility', 'playground', 'directory'
    ]
  },
  {
    id: 'product-saas',
    labels: { en: 'Product, SaaS & Growth', 'pt-BR': 'Produto, SaaS & Negócios' },
    color: '#E3B23C',
    domains: ['stripe.com', 'indiehackers.com', 'ycombinator.com'],
    keywords: [
      'saas', 'micro-saas', 'microsaas', 'mrr', 'arr', 'churn', 'ltv', 'cac', 'b2b', 'startup',
      'startups', 'founder', 'indie hacker', 'bootstrapped', 'monetize', 'pricing', 'preco',
      'stripe', 'checkout', 'sales', 'vendas', 'funnel', 'funil', 'copywriting', 'seo', 'growth',
      'marketing', 'launch', 'lancamento', 'distribution', 'distribuicao', 'branding', 'crm', 'leads'
    ]
  },
  {
    id: 'career-learning',
    labels: { en: 'Career & Learning', 'pt-BR': 'Carreira & Estudos' },
    color: '#6EB56E',
    domains: ['roadmap.sh', 'linkedin.com', 'obsidian.md', 'notion.so'],
    keywords: [
      'career', 'carreira', 'interview', 'entrevista', 'resume', 'curriculo', 'portfolio',
      'freelance', 'remote', 'remoto', 'senior', 'staff engineer', 'tech lead', 'management',
      'leadership', 'lideranca', 'productivity', 'produtividade', 'habit', 'habito', 'study',
      'estudo', 'estudos', 'book', 'books', 'livro', 'livros', 'reading', 'leitura', 'obsidian',
      'notion', 'second brain', 'roadmap', 'course', 'curso', 'cursos'
    ]
  },
  {
    id: 'media-reading',
    labels: { en: 'Media, Essays & Culture', 'pt-BR': 'Mídia, Leituras & Cultura' },
    color: '#F29A4A',
    domains: ['youtube.com', 'youtu.be', 'substack.com', 'medium.com', 'spotify.com'],
    keywords: [
      'podcast', 'essay', 'newsletter', 'substack', 'storytelling', 'video editing', 'thumbnail',
      'youtube', 'creator', 'audiencia', 'writing', 'escrita', 'photography', 'cinema', 'film',
      'filme', 'anime', 'music', 'musica', 'game', 'games', 'fitness', 'health', 'saude',
      'philosophy', 'filosofia', 'history', 'historia', 'finance', 'financas', 'bitcoin', 'crypto'
    ]
  },
  {
    id: UNCATEGORIZED_ID,
    labels: { en: 'Uncategorized', 'pt-BR': 'Geral / Outros' },
    color: '#8E8E93',
    domains: [],
    keywords: [],
    system: true
  }
];

export function normalizeForMatch(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

function countKeywordMatches(normalizedBlob, keyword) {
  const kw = normalizeForMatch(keyword).trim();
  if (!kw) return 0;
  // Use word-like boundaries for alphanumeric tokens, relaxed boundaries for symbols like c++ / ui/ux
  const startsWord = /^[a-z0-9]/.test(kw);
  const endsWord = /[a-z0-9]$/.test(kw);
  const pattern = (startsWord ? '(?<![a-z0-9])' : '') + escapeRegExp(kw) + (endsWord ? '(?![a-z0-9])' : '');
  try {
    const rgx = new RegExp(pattern, 'g');
    const m = normalizedBlob.match(rgx);
    return m ? m.length : 0;
  } catch {
    return normalizedBlob.includes(kw) ? 1 : 0;
  }
}

export function cloneDefaultCategories() {
  return DEFAULT_CATEGORIES.map((c) => ({
    id: c.id,
    labels: { ...c.labels },
    customName: null,
    color: c.color,
    domains: [...c.domains],
    keywords: [...c.keywords],
    system: Boolean(c.system)
  }));
}

export function getCategoryDisplayName(cat, lang = 'en') {
  if (!cat) return lang === 'pt-BR' ? 'Geral / Outros' : 'Uncategorized';
  if (cat.customName && cat.customName.trim()) return cat.customName.trim();
  if (cat.labels) {
    return cat.labels[lang] || cat.labels.en || cat.labels['pt-BR'] || cat.id;
  }
  return cat.name || cat.id;
}

export function slugifyCategoryId(name) {
  const base = normalizeForMatch(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `cat-${Date.now().toString(36)}`;
}

function buildSearchBlob(b) {
  const parts = [b.text || ''];
  if (b.article) {
    parts.push(b.article.title || '');
    parts.push(b.article.preview_text || '');
  }
  if (b.quoted_tweet) {
    parts.push(b.quoted_tweet.text || '');
  }
  if (Array.isArray(b.links)) {
    for (const l of b.links) {
      parts.push(l.url || '');
      parts.push(l.display || '');
    }
  }
  return normalizeForMatch(parts.join('\n'));
}

const PROMPT_RE = /(?:^|[^a-z0-9])(prompt|prompts|system prompt|mega prompt|copie e cole|copy and paste|act as|atue como)(?:$|[^a-z0-9])/;
const THREAD_RE = /(🧵|(?:^|[^a-z0-9])(thread|fio|segue o fio)(?:$|[^a-z0-9])|\b1\/\d+)/;
const TOOL_RE = /(?:^|[^a-z0-9])(gratis|gratuito|free|open source|open-source|self-hosted|ferramenta|ferramentas|tool|tools|extension|extensao|plugin|biblioteca|library|repo|repositorio)(?:$|[^a-z0-9])/;

export function extractAutoTags(bookmark) {
  const flags = bookmark.flags || {};
  const blob = buildSearchBlob(bookmark);
  const tags = new Set();

  if (flags.has_github) tags.add('github');
  if (flags.has_youtube) tags.add('youtube');
  if (flags.has_x_article) tags.add('article');
  if (flags.is_long) tags.add('long-post');
  if (flags.has_video) tags.add('video');
  if (PROMPT_RE.test(blob)) tags.add('prompt');
  if (THREAD_RE.test(blob)) tags.add('thread');
  if (TOOL_RE.test(blob) || flags.has_github) tags.add('tool');

  return Array.from(tags).sort();
}

export function classifyBookmark(bookmark, categories = DEFAULT_CATEGORIES) {
  const blob = buildSearchBlob(bookmark);
  const linkDomains = new Set(
    (bookmark.links || []).map((l) => String(l.domain || '').toLowerCase().replace(/^www\./, ''))
  );
  if (bookmark.quoted_tweet?.links) {
    for (const l of bookmark.quoted_tweet.links) {
      linkDomains.add(String(l.domain || '').toLowerCase().replace(/^www\./, ''));
    }
  }

  let bestId = UNCATEGORIZED_ID;
  let bestScore = 0;

  for (const cat of categories) {
    if (!cat || cat.id === UNCATEGORIZED_ID || cat.system) continue;
    let score = 0;

    if (Array.isArray(cat.domains)) {
      for (const dom of cat.domains) {
        const cleanDom = String(dom || '').toLowerCase().replace(/^www\./, '').trim();
        if (!cleanDom) continue;
        for (const ld of linkDomains) {
          if (ld === cleanDom || ld.endsWith('.' + cleanDom)) {
            score += 3;
          }
        }
      }
    }

    if (Array.isArray(cat.keywords)) {
      for (const kw of cat.keywords) {
        const hits = countKeywordMatches(blob, kw);
        if (hits > 0) {
          score += Math.min(hits, 4); // cap single-keyword dominance
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = cat.id;
    }
  }

  const autoTags = extractAutoTags(bookmark);
  return {
    categoryId: bestScore > 0 ? bestId : UNCATEGORIZED_ID,
    autoTags
  };
}

export function applyClassification(bookmark, categories = DEFAULT_CATEGORIES) {
  const { categoryId, autoTags } = classifyBookmark(bookmark, categories);
  return {
    ...bookmark,
    auto_category: categoryId,
    auto_tags: autoTags
  };
}
