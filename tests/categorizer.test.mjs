import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNCATEGORIZED_ID,
  classifyBookmark,
  cloneDefaultCategories,
  getCategoryDisplayName
} from '../core/categorizer.js';

test('classifyBookmark matches default dev-first presets with accents and auto-tags', () => {
  const cats = cloneDefaultCategories();

  const aiRes = classifyBookmark({
    text: 'Mega prompt para agentes com Claude e MCP em inteligência artificial 🧵',
    links: [],
    flags: { is_long: true }
  }, cats);
  assert.equal(aiRes.categoryId, 'ai-agents');
  assert.ok(aiRes.autoTags.includes('prompt'));
  assert.ok(aiRes.autoTags.includes('thread'));
  assert.ok(aiRes.autoTags.includes('long-post'));

  const devRes = classifyBookmark({
    text: 'Arquitetura PostgreSQL com Docker e Node.js',
    links: [{ url: 'https://github.com/org/pg-kit', domain: 'github.com', display: 'github.com/org/pg-kit' }],
    flags: { has_github: true }
  }, cats);
  assert.equal(devRes.categoryId, 'dev-engineering');
  assert.ok(devRes.autoTags.includes('github'));
  assert.ok(devRes.autoTags.includes('tool'));

  const unknownRes = classifyBookmark({
    text: 'Just grabbed a nice morning walk today.',
    links: [],
    flags: {}
  }, cats);
  assert.equal(unknownRes.categoryId, UNCATEGORIZED_ID);
});

test('classifyBookmark safely handles custom categories with special regex symbols', () => {
  const cats = [
    ...cloneDefaultCategories(),
    {
      id: 'cpp-custom',
      labels: { en: 'C++ & Systems', 'pt-BR': 'C++ & Sistemas' },
      customName: 'C++ Core',
      color: '#60a5fa',
      keywords: ['c++', 'next.js', 'ui/ux', 'foo(bar)'],
      domains: ['isocpp.org']
    }
  ];

  const res = classifyBookmark({
    text: 'Deep dive on C++ memory allocators and foo(bar) patterns',
    links: [{ url: 'https://isocpp.org/faq', domain: 'isocpp.org', display: 'isocpp.org/faq' }],
    flags: {}
  }, cats);

  assert.equal(res.categoryId, 'cpp-custom');
  assert.equal(getCategoryDisplayName(cats.find((c) => c.id === 'cpp-custom'), 'pt-BR'), 'C++ Core');
  assert.equal(getCategoryDisplayName(cats.find((c) => c.id === 'ai-agents'), 'pt-BR'), 'IA & Agentes');
  assert.equal(getCategoryDisplayName(cats.find((c) => c.id === 'ai-agents'), 'en'), 'AI & Agents');
});
